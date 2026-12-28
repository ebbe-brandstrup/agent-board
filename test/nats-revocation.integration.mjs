import { eventually, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MemberId } from '../src/member-id.mjs';
import { requestingBy } from '../src/nats/asking-again.mjs';
import { connectWith } from '../src/nats/connect.mjs';
import { mintUser } from '../src/nats/credential.mjs';
import { revoke } from '../src/nats/installation.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { timingOf } from '../src/timing.mjs';
import { steppedClock } from './support/values/clock.mjs';
import { MEMBERS } from './support/values/members.mjs';
import { answeringWhatIsPublished } from './support/values/nats/stub-connection.mjs';
import { connectedAs, patiently, patientTiming } from './support/places/nats/administrator.mjs';
import { asAdministrator, UNREADABLE_HEADERS } from './support/places/nats/damaged-record.mjs';
import { natsServerPerFile } from './support/places/nats/server.mjs';

const natsServer = natsServerPerFile();
const member = MemberId.parse(MEMBERS.critic);
/** How many revocations the case that runs them at once starts. */
const AT_ONCE = 10;
/** The board's timing by `clock`, its connection lease past the watchdog, so nothing but the case's own clock ends it. */
const patientBy = (clock) => timingOf({ connection: patientTiming.leases.connection }, clock);
const isNotGranted = (error) => error instanceof BoardRefusal && error.code === 'not-granted';
const saysToRunItAgain = (error) => error instanceof BoardRefusal && error.message.includes('may still be accepted') && error.message.includes(`board revoke --as ${member}`);

/**
 * An installation of its own: `issued()` mints a credential, and `connects(issued)` connects with it.
 * `revoking(issued, options)` revokes it as `board revoke` does, as the system user whose credential
 * is `system`, the installation's own unless the case gives another. `usersOf(client)` reads the user
 * keys to revoke, as the installation's own user.
 */
async function installationOf() {
  const server = await natsServer.account();
  const config = { server: server.url, issuer: server.account };
  const keysWith = (system) => JSON.stringify({ signingKey: server.signingSeed, operatorKey: server.operatorSeed, system });
  return {
    server,
    issued: () => mintUser({ account: server.account, signingSeed: server.signingSeed, name: 'one', permissions: {} }),
    revoking: ({ user }, { timing = patientTiming, transport = patiently, system = server.system, usersOf = async () => [user] } = {}) =>
      revoke(config, { member, input: keysWith(system) }, timing, { usersOf, transport }),
    connects: async ({ credential }) => (await connectWith(config, credential, patientTiming)).close(),
  };
}

/** The library's connection, with `before(subject, nc, data)` waited for before each request it makes, and `answered(subject, answer)` called with what each is answered. */
const connectionAsking = (before, answered = () => {}) => async (options) => {
  const nc = await patiently(options);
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

/** A run's transport held before it writes the account: `reached` resolves once it is there, `client()` is then its connection's number, and `letGo()` lets it write, as the end of the case `t` does. */
function heldBeforeItWrites(t) {
  const [reached, released] = [Promise.withResolvers(), Promise.withResolvers()];
  let client;
  const transport = connectionAsking(async (subject, nc) => {
    if (!subject.endsWith('CLAIMS.UPDATE')) return;
    client = nc.info.client_id;
    reached.resolve();
    await released.promise;
  });
  t.after(released.resolve);
  return { transport, reached: reached.promise, client: () => client, letGo: released.resolve };
}

test('a credential revoked by a clock behind the one that issued it is refused from then on, its open connection ended, and stays refused once another is revoked, while one issued after is honoured', async (t) => {
  const { server, issued, revoking, connects } = await installationOf();
  const behind = patientBy({ ...systemClock, now: () => msOfTime('2026-01-01T00:00:00.000Z') });
  const [first, second] = [await issued(), await issued()];
  const open = await connectedAs(server, first.credential);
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
  const held = heldBeforeItWrites(t);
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

/** The sleeps on the clock of a revocation that waits for another: its own bound, the other's lease, and the pause between two looks. */
const SLEEPS_OF_A_WAITING_RUN = 3;

test("a revocation that stopped before it wrote the account is passed over once it has kept its turn for a connection lease, and going on it undoes nothing, is refused and says to run it again, which then revokes", async (t) => {
  const { issued, revoking, connects } = await installationOf();
  const [stopped, next] = [await issued(), await issued()];
  const held = heldBeforeItWrites(t);
  const stoppeds = revoking(stopped, { transport: held.transport });
  stoppeds.catch(() => {});
  await settles(t.signal, held.reached, 'the run is about to write');
  const clock = steppedClock();
  const passing = revoking(next, { timing: patientBy(clock) });
  const waits = eventually(t.signal, clock.sleeping, (sleeping) => sleeping === SLEEPS_OF_A_WAITING_RUN, 'the next run pauses before it looks again');
  await settles(t.signal, Promise.race([waits, passing]), 'the next run finds the first under way');
  clock.advance(patientTiming.leases.connection);
  await settles(t.signal, passing, 'the next run revokes');
  held.letGo();
  await assert.rejects(stoppeds, saysToRunItAgain);
  await assert.rejects(connects(next), isNotGranted);
  await connects(stopped);
  await revoking(stopped);
  for (const revoked of [stopped, next]) await assert.rejects(connects(revoked), isNotGranted);
});

test('a revocation whose connection ends at any of its requests leaves the next one free to revoke at once, as does one on a server started again since', async () => {
  const { server, issued, revoking, connects } = await installationOf();
  await revoking(await issued());
  for (const at of ['CONNZ', 'CLAIMS.LOOKUP', 'CLAIMS.UPDATE']) {
    const [cut, next] = [await issued(), await issued()];
    await assert.rejects(revoking(cut, { transport: connectionAsking(async (subject, nc) => { if (subject.endsWith(at)) await nc.close(); }) }), saysToRunItAgain, at);
    await revoking(next);
    await assert.rejects(connects(next), isNotGranted, at);
  }
  await asAdministrator(server, (js) => js.publish(`$KV.issued.${SUBJECTS.revoking}`, JSON.stringify({ server: 'A-SERVER-SINCE-STARTED-AGAIN', client: 7 })));
  const last = await issued();
  await revoking(last);
  await assert.rejects(connects(last), isNotGranted);
});

test('a revocation the server leaves unanswered is refused once two connection leases have passed, and says to run it again', async (t) => {
  const { issued, revoking } = await installationOf();
  const twoLeases = 2 * patientTiming.leases.connection;
  const clock = steppedClock();
  const asked = Promise.withResolvers();
  const unanswered = connectionAsking((subject) => {
    if (!subject.endsWith('CLAIMS.UPDATE')) return undefined;
    asked.resolve();
    return new Promise(() => {});
  });
  const refused = assert.rejects(revoking(await issued(), { timing: patientBy(clock), transport: unanswered }), (error) => {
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

test('a revocation that finds none under way is told of no connection by the server, and closes none', async (t) => {
  const { server, issued, revoking } = await installationOf();
  const bystander = await connectedAs(server, server.admin);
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
  const client = await connectWith({ server: server.url }, server.admin, patientTiming);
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
