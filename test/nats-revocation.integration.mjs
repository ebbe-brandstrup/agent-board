import { eventually, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { jetstream } from '@nats-io/jetstream';
import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { MemberId } from '../src/member-id.mjs';
import { requestingBy } from '../src/nats/asking-again.mjs';
import { connectWith } from '../src/nats/connect.mjs';
import { mintUser } from '../src/nats/credential.mjs';
import { revoke } from '../src/nats/installation.mjs';
import { turnTaken } from '../src/nats/revocation-turn.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { timingOf } from '../src/timing.mjs';
import { steppedClock, systemTiming } from './support/values/clock.mjs';
import { MEMBERS } from './support/values/members.mjs';
import { answeringWhatIsPublished } from './support/values/nats/stub-connection.mjs';
import { asAdministrator, UNREADABLE_HEADERS } from './support/places/nats/damaged-record.mjs';
import { delayingProxy } from './support/places/nats/delaying-proxy.mjs';
import { natsServerPerFile } from './support/places/nats/server.mjs';

const natsServer = natsServerPerFile();
const member = MemberId.parse(MEMBERS.critic);
/** How many revocations the case that runs them at once starts. */
const AT_ONCE = 10;
/** A connection lease short enough for a case to wait it out, and long enough for a loaded machine to connect within. */
const shortLease = timingOf({ connection: 6000 }, systemClock);
/** How long the link of the case over a slow one takes each way: a look at a turn, of two requests, then takes four times its pause. */
const SLOW_LINK_MS = 50;
const isNotGranted = (error) => error instanceof BoardRefusal && error.code === 'not-granted';
const saysToRunItAgain = (error) => error instanceof BoardRefusal && error.message.includes('may still be accepted') && error.message.includes(`board revoke --as ${member}`);
const authenticatorFor = (credential) => credsAuthenticator(new TextEncoder().encode(credential));

/**
 * An installation of its own: `issued()` mints a credential, and `connects(issued)` connects with it.
 * `revoking(issued, options)` revokes it as `board revoke` does, through the server at `url` and as
 * the system user whose credential is `system`, the installation's own unless the case gives others. `usersOf(client)`
 * reads the user keys to revoke, as the installation's own user.
 */
async function installationOf() {
  const server = await natsServer.account();
  const config = { server: server.url, issuer: server.account };
  const keysWith = (system) => JSON.stringify({ signingKey: server.signingSeed, operatorKey: server.operatorSeed, system });
  return {
    server,
    issued: () => mintUser({ account: server.account, signingSeed: server.signingSeed, name: 'one', permissions: {} }),
    revoking: ({ user }, { timing = systemTiming, transport = connect, url = server.url, system = server.system, usersOf = async () => [user] } = {}) =>
      revoke({ ...config, server: url }, { member, input: keysWith(system) }, timing, { usersOf, transport }),
    connects: async ({ credential }) => (await connectWith(config, credential, systemTiming)).close(),
  };
}

/** The library's connection, with `before(subject, nc, data)` waited for before each request it makes, and `answered(subject, answer)` called with what each is answered. */
const connectionAsking = (before, answered = () => {}) => async (options) => {
  const nc = await connect(options);
  const request = async (subject, data, ...rest) => {
    await before(subject, nc, data);
    const answer = await nc.request(subject, data, ...rest);
    answered(subject, answer);
    return answer;
  };
  return answeringWhatIsPublished(requestingBy(nc, request));
};

/** Whether a request looks whether the connection of the client numbered `client` is open. */
const looksAt = (client, subject, data) => subject.endsWith('.CONNZ') && JSON.parse(data).cid === client;

/** A run's transport held before it writes the account: `reached` resolves once it is there, `client()` is then its connection's number, and `letGo()` lets it write. */
function heldBeforeItWrites() {
  const [reached, released] = [Promise.withResolvers(), Promise.withResolvers()];
  let client;
  const transport = connectionAsking(async (subject, nc) => {
    if (!subject.endsWith('CLAIMS.UPDATE')) return;
    client = nc.info.client_id;
    reached.resolve();
    await released.promise;
  });
  return { transport, reached: reached.promise, client: () => client, letGo: released.resolve };
}

test('a credential revoked by a clock behind the one that issued it is refused from then on, its open connection ended, and stays refused once another is revoked, while one issued after is honoured', async (t) => {
  const { server, issued, revoking, connects } = await installationOf();
  const behind = timingOf(undefined, { ...systemClock, now: () => msOfTime('2026-01-01T00:00:00.000Z') });
  const [first, second] = [await issued(), await issued()];
  const open = await connect({ servers: server.url, authenticator: authenticatorFor(first.credential), reconnect: false });
  t.after(() => open.close());

  await revoking(first, { timing: behind });
  await assert.rejects(connects(first), isNotGranted);
  assert.match(String(await settles(t.signal, open.closed(), 'the server ends the open connection')), /User Authentication Revoked/);
  await connects(second);
  await revoking(second, { timing: behind });
  for (const revoked of [first, second]) await assert.rejects(connects(revoked), isNotGranted);
  await connects(await issued());
});

test("a turn to revoke that cannot be read is no turn: the next revocation writes over it, and revokes", async () => {
  const { server, issued, revoking, connects } = await installationOf();
  for (const headers of [UNREADABLE_HEADERS, undefined]) {
    await asAdministrator(server, (js) => js.publish(`$KV.issued.${SUBJECTS.revoking}`, 'SECRET', { headers }));
    const credential = await issued();
    await revoking(credential);
    await assert.rejects(connects(credential), isNotGranted);
  }
});

test('of revocations run at once, each refuses the credential it named', async () => {
  const { issued, revoking, connects } = await installationOf();
  const credentials = await Promise.all(Array.from({ length: AT_ONCE }, issued));
  await Promise.all(credentials.map((each) => revoking(each)));
  for (const each of credentials) await assert.rejects(connects(each), isNotGranted);
});

test('a revocation waits for one under way to write the account, and neither undoes the other', async (t) => {
  const { issued, revoking, connects } = await installationOf();
  const [first, second] = [await issued(), await issued()];
  const held = heldBeforeItWrites();
  const firsts = revoking(first, { transport: held.transport });
  await settles(t.signal, held.reached, 'the first run is about to write');
  const [actedOnALook, looks] = [Promise.withResolvers(), []];
  const seconds = revoking(second, { transport: connectionAsking((subject, _nc, asked) => {
    if (looksAt(held.client(), subject, asked) && looks.push(subject) === 2) actedOnALook.resolve();
  }) });
  await settles(t.signal, Promise.race([actedOnALook.promise, seconds]), 'the second run has found the first under way, and looks again');
  held.letGo();
  await settles(t.signal, Promise.all([firsts, seconds]), 'both runs revoke');
  for (const revoked of [first, second]) await assert.rejects(connects(revoked), isNotGranted);
});

test("a revocation that stopped before it wrote the account is passed over once it has kept its turn for a connection lease, and going on it undoes nothing, is refused and says to run it again, which then revokes", async (t) => {
  const { issued, revoking, connects } = await installationOf();
  const [stopped, next] = [await issued(), await issued()];
  const held = heldBeforeItWrites();
  const stoppeds = revoking(stopped, { transport: held.transport });
  stoppeds.catch(() => {});
  await settles(t.signal, held.reached, 'the run is about to write');
  await revoking(next, { timing: shortLease });
  held.letGo();
  await assert.rejects(stoppeds, saysToRunItAgain);
  await assert.rejects(connects(next), isNotGranted);
  await connects(stopped);
  await revoking(stopped);
  for (const revoked of [stopped, next]) await assert.rejects(connects(revoked), isNotGranted);
});

test('a revocation whose connection ends at any of its requests leaves the next one free to revoke at once, as does one on a server started again since', async (t) => {
  const { server, issued, revoking, connects } = await installationOf();
  await revoking(await issued());
  for (const at of ['CONNZ', 'CLAIMS.LOOKUP', 'CLAIMS.UPDATE']) {
    const [cut, next] = [await issued(), await issued()];
    await assert.rejects(revoking(cut, { transport: connectionAsking(async (subject, nc) => { if (subject.endsWith(at)) await nc.close(); }) }), saysToRunItAgain, at);
    await revoking(next);
    await assert.rejects(connects(next), isNotGranted, at);
  }
  const admin = await connect({ servers: server.url, authenticator: authenticatorFor(server.admin) });
  t.after(() => admin.close());
  await jetstream(admin).publish('$KV.issued.=.revoking', JSON.stringify({ server: 'A-SERVER-SINCE-STARTED-AGAIN', client: 7 }));
  const last = await issued();
  await revoking(last);
  await assert.rejects(connects(last), isNotGranted);
});

test('a revocation the server leaves unanswered is refused once two connection leases have passed, and says to run it again', async (t) => {
  const { issued, revoking } = await installationOf();
  const twoLeases = 2 * systemTiming.leases.connection;
  const clock = steppedClock();
  const asked = Promise.withResolvers();
  const unanswered = connectionAsking((subject) => {
    if (!subject.endsWith('CLAIMS.UPDATE')) return undefined;
    asked.resolve();
    return new Promise(() => {});
  });
  const refused = assert.rejects(revoking(await issued(), { timing: timingOf(undefined, clock), transport: unanswered }), (error) => {
    assert.ok(saysToRunItAgain(error), String(error));
    assert.deepEqual([error.code, error.message.includes(`within ${twoLeases} ms`)], ['board-failed', true], error.message);
    return true;
  });
  await settles(t.signal, Promise.race([asked.promise, refused]), 'the account is sent to the server');
  clock.advance(twoLeases - 1);
  assert.equal(clock.sleeping(), 1, 'the revocation is still waited for');
  clock.advance(1);
  await settles(t.signal, refused, 'the revocation is refused');
});

test('a revocation that stopped is passed over, within the time the next one may take, over a slow link to the server too', async (t) => {
  const { server, issued, revoking, connects } = await installationOf();
  const far = await delayingProxy(server.url, SLOW_LINK_MS);
  t.after(() => far.close());
  const held = heldBeforeItWrites();
  const stoppeds = revoking(await issued(), { transport: held.transport });
  stoppeds.catch(() => {});
  await settles(t.signal, held.reached, 'the run is about to write');
  const next = await issued();
  await revoking(next, { timing: shortLease, url: far.url });
  held.letGo();
  await assert.rejects(stoppeds, saysToRunItAgain);
  await assert.rejects(connects(next), isNotGranted);
});

/** The system connections and the installation's own client of a case that takes turns itself: `named(nc)` writes `nc` as the holder of the turn. */
async function turnsOf(t, server) {
  const system = async () => {
    const nc = await connect({ servers: server.url, authenticator: authenticatorFor(server.system), reconnect: false });
    t.after(() => nc.close());
    return nc;
  };
  const client = await connectWith({ server: server.url }, server.admin, systemTiming);
  t.after(() => client.close());
  const bucket = await client.bucket('issued');
  return { system, client, named: (nc) => bucket.put('=.revoking', JSON.stringify({ server: nc.info.server_id, client: nc.info.client_id })) };
}

const LEASE = 30_000;
/** Longer than the pause between two looks at a turn, and much shorter than the lease. */
const A_LOOK = 1000;

/** Resolves once a waiting run has begun the lease of the run before it and pauses before it looks again: the two sleeps on its clock. */
const waitsToLook = (signal, clock) => eventually(signal, clock.sleeping, (sleeping) => sleeping === 2, 'the waiting run pauses before it looks again');

test('a run whose turn began while another waited is given a whole lease of its own, and is closed once that has passed', async (t) => {
  const { server } = await installationOf();
  const { system, client, named } = await turnsOf(t, server);
  const [first, second, waiting] = [await system(), await system(), await system()];
  const clock = steppedClock();
  await named(first);
  const taken = turnTaken(client, waiting, { clock, lease: LEASE });
  await waitsToLook(t.signal, clock);
  clock.advance(LEASE - 2 * A_LOOK);
  await waitsToLook(t.signal, clock);
  await named(second);
  const askedOfTheFirst = JSON.stringify({ cid: first.info.client_id });
  await first.close();
  await eventually(t.signal, async () => (await second.request(`$SYS.REQ.SERVER.${second.info.server_id}.CONNZ`, askedOfTheFirst)).json().data.connections.length, (listed) => listed === 0, 'the server lists the first run no more');
  clock.advance(A_LOOK);
  await waitsToLook(t.signal, clock);
  clock.advance(LEASE - A_LOOK);
  await settles(t.signal, Promise.race([waitsToLook(t.signal, clock), taken]), 'the waiting run has looked at the second');
  assert.equal(second.isClosed(), false);
  clock.advance(A_LOOK);
  await settles(t.signal, taken, 'the waiting run takes the turn');
  await settles(t.signal, second.closed(), "the second run's connection is closed");
});

test('a run whose connection ends while it waits for another leaves no timer', async (t) => {
  const { server } = await installationOf();
  const { system, client, named } = await turnsOf(t, server);
  const [holder, waiting] = [await system(), await system()];
  const clock = steppedClock();
  await named(holder);
  const refused = assert.rejects(turnTaken(client, waiting, { clock, lease: LEASE }));
  await waitsToLook(t.signal, clock);
  await waiting.close();
  clock.advance(A_LOOK);
  await settles(t.signal, refused, 'the waiting run fails');
  assert.equal(clock.sleeping(), 0);
});

test('a revocation that finds none under way is told of no connection by the server, and closes none', async (t) => {
  const { server, issued, revoking } = await installationOf();
  const bystander = await connect({ servers: server.url, authenticator: authenticatorFor(server.admin), reconnect: false });
  t.after(() => bystander.close());
  const told = [];
  await revoking(await issued(), { transport: connectionAsking(() => {}, (subject, answer) => { if (subject.endsWith('.CONNZ')) told.push(answer.json().data.connections); }) });
  assert.deepEqual(told, [[]]);
  await bystander.flush();
  assert.equal(bystander.isClosed(), false);
});

test("a request the server refuses the installation's own user is put down to that user, and not to the system user", async () => {
  const { issued, revoking } = await installationOf();
  await assert.rejects(revoking(await issued(), { usersOf: (client) => client.jsm.getAccountInfo() }), (error) => {
    assert.equal(error.code, 'not-granted');
    for (const part of ['the user installation (', '`$JS.API.INFO`', 'signing key']) assert.ok(error.message.includes(part), `${part}: ${error.message}`);
    for (const other of ['the user system', '$SYS.REQ', 'board issue']) assert.ok(!error.message.includes(other), error.message);
    return true;
  });
});

/** What a revocation asks of the server, as the subjects its system user may publish to. */
const REVOKES_BY = { look: '$SYS.REQ.SERVER.*.CONNZ', close: '$SYS.REQ.SERVER.*.KICK', read: '$SYS.REQ.ACCOUNT.*.CLAIMS.LOOKUP', write: '$SYS.REQ.CLAIMS.UPDATE' };

test('a system user that may not do all a revocation asks is refused at its first run, the account unchanged, by a refusal that names the user, what it may not do and what to allow it', async () => {
  for (const [missing, subject] of Object.entries(REVOKES_BY)) {
    const { server, issued, revoking, connects } = await installationOf();
    const one = await issued();
    const system = await server.systemUserAllowed(Object.values(REVOKES_BY).filter((allowed) => allowed !== subject));
    await assert.rejects(revoking(one, { system }), (error) => {
      assert.equal(error.code, 'not-granted', missing);
      for (const part of ['narrowed', `.${subject.split('.').at(-1)}\``, '`$SYS.REQ.>`', `board revoke --as ${member}`]) assert.ok(error.message.includes(part), `${part}: ${error.message}`);
      assert.ok(!error.message.includes('board issue'), error.message);
      return true;
    });
    await connects(one);
  }
});

test('a system user that may not look at connections or close one is refused before the turn to revoke is taken, and one allowed all a revocation asks revokes', async (t) => {
  const { server, issued, revoking, connects } = await installationOf();
  const client = await connectWith({ server: server.url }, server.admin, systemTiming);
  t.after(() => client.close());
  const turn = async () => (await client.bucket('issued')).get('=.revoking');
  const one = await issued();
  for (const subject of [REVOKES_BY.look, REVOKES_BY.close]) {
    const system = await server.systemUserAllowed(Object.values(REVOKES_BY).filter((allowed) => allowed !== subject));
    await assert.rejects(revoking(one, { system }), isNotGranted);
    assert.equal(await turn(), null, subject);
  }
  await revoking(one, { system: await server.systemUserAllowed(['$SYS.REQ.>']) });
  await assert.rejects(connects(one), isNotGranted);
});
