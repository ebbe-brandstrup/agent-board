import { eventually, settles, test, WATCHDOG_MS } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { harnessEvent } from './support/values/harness-events.mjs';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { jetstream, jetstreamManager } from '@nats-io/jetstream';
import { createAccount } from '@nats-io/nkeys';
import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { requestFileName } from '../src/forwarder/requests.mjs';
import { MemberId } from '../src/member-id.mjs';
import { mintUser } from '../src/nats/credential.mjs';
import { BoardId } from '../src/ids.mjs';
import { provision } from '../src/nats/installation.mjs';
import { streams } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { MEANING_OF_ABSENCE, newPost, serialiseRecord } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { frameShown } from './support/values/frames.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { UNREADABLE_HEADERS } from './support/places/nats/damaged-record.mjs';
import { startForwarder } from './support/places/nats/board-factory.mjs';
import { silencingProxy } from './support/places/nats/silencing-proxy.mjs';
import { natsInstallations } from './support/places/nats/installation.mjs';
import { listenWaiting } from './support/places/nats/listen-waiting.mjs';
import { runCommand } from './support/places/run-board.mjs';

const { builder, critic, orchestrator } = MEMBERS;
const installation = natsInstallations();
/** An installation whose server takes a line of 64 KiB, shorter than the board asks for. */
const installationOfAShorterLine = natsInstallations({ line: 64 * 1024 });
const ACCOUNT = createAccount();
/** A listen's `--timeout` past the watchdog, which fails the case where the listen's process stays for its own timeout rather than ending with its connection. */
const LONGER_THAN_A_CASE_WAITS = String(10 * WATCHDOG_MS);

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

test("A63 issuing a credential longer than the server's line prints none, says which setting to raise and leaves it recorded for revoking, while a shorter one is issued", async (t) => {
  const { server, run, grants } = await installationOfAShorterLine(t);
  const others = Array.from({ length: 150 }, (_, index) => `run/member-${index}`);
  const members = { [critic]: { address: others, read: others }, ...Object.fromEntries(others.map((id) => [id, { address: [critic] }])) };
  await writeFile(path.join(grants, 'members.json'), JSON.stringify({ members }));
  const tooLong = await run(['issue', '--as', critic, '--grants', grants], server.signingSeed);
  assert.deepEqual([tooLong.status, tooLong.value.refused, tooLong.value.credential], [1, 'no-board', undefined], JSON.stringify(tooLong.value));
  const [, bytes] = /new credential, of (\d+) bytes/.exec(tooLong.value.why) ?? [];
  assert.ok(Number(bytes) > 64 * 1024 && tooLong.value.why.includes(`\`max_control_line\` is under ${Number(bytes) + 4 * 1024}`), tooLong.value.why);
  const short = await run(['issue', '--as', others[0], '--grants', grants], server.signingSeed);
  assert.deepEqual([short.status, short.value.member, typeof short.value.credential], [0, others[0], 'string'], JSON.stringify(short.value));
  const revoked = await run(['revoke', '--as', critic], JSON.stringify({ signingKey: server.signingSeed, operatorKey: server.operatorSeed, system: server.system }));
  assert.deepEqual([revoked.status, revoked.value.users?.length], [0, 1], JSON.stringify(revoked.value));
});

test('a forwarder stopped while the server leaves a read unanswered, over a connection that stays open, ends as stopped rather than once the server answers', async (t) => {
  const { server, env, grants } = await installation(t);
  const proxy = await silencingProxy(server.url);
  t.after(() => proxy.close());
  const home = await mkdtemp(path.join(tmpdir(), 'board-nats-silenced-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = path.join(home, 'config.json');
  await writeFile(config, JSON.stringify({ ...JSON.parse(await readFile(env.BOARD_CONFIG, 'utf8')), server: proxy.url, leases: { connection: 10 * WATCHDOG_MS } }));
  const forwarder = await startForwarder({ ...env, BOARD_CONFIG: config }, home, { grantsFolder: grants, signingSeed: server.signingSeed, url: proxy.url });
  t.after(forwarder.stop);
  await settles(t.signal, proxy.silence('$JS.API.STREAM.MSG.GET.'), 'the forwarder reads, and is not answered');
  forwarder.kill('SIGTERM');
  const output = await eventually(t.signal, () => readFile(forwarder.output, 'utf8'), (text) => text.includes('"stopped"'), 'the forwarder says it stopped');
  assert.deepEqual(output.trimEnd().split('\n').map((line) => JSON.parse(line)), [{ forwarding: proxy.url }, { stopped: proxy.url }]);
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
  assert.deepEqual(await run(['present', critic], '', { BOARD_KEEPER: after.first.keeper }), { status: 0, value: { present: false, means: MEANING_OF_ABSENCE } });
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

test("a member's listen waiting on the board is refused not-granted, exit 1, as soon as the member is revoked, its process ending long before its own timeout", async (t) => {
  const { server, run, grants, keep } = await installation(t);
  const kept = await keep(JSON.stringify((await run(['issue', '--as', critic, '--grants', grants], server.signingSeed)).value));
  const { waits } = await listenWaiting(t, server, critic);
  const listening = run(['listen', '--as', critic, '--timeout', LONGER_THAN_A_CASE_WAITS], '', { BOARD_KEEPER: kept.first.keeper });
  await waits(listening);
  const keys = JSON.stringify({ signingKey: server.signingSeed, operatorKey: server.operatorSeed, system: server.system });
  assert.equal((await run(['revoke', '--as', critic], keys)).status, 0);
  const { status, value } = await listening;
  assert.deepEqual([status, value.refused], [1, 'not-granted'], JSON.stringify(value));
});

test('board-read with --timeout, while the forwarder is stopped and its lease still runs, ends by then, its read left on the board, and the forwarder records it once it goes on', async (t) => {
  const { server, run, env, grants, forward, keep } = await installation(t);
  await writeFile(env.BOARD_CONFIG, JSON.stringify({ ...JSON.parse(await readFile(env.BOARD_CONFIG, 'utf8')), leases: { forwarder: 2 * WATCHDOG_MS } }));
  const forwarder = await forward();
  const asMember = async (member) => ({ BOARD_KEEPER: (await keep(JSON.stringify((await run(['issue', '--as', member, '--grants', grants], server.signingSeed)).value))).first.keeper });
  const [asBuilder, asCritic] = [await asMember(builder), await asMember(critic)];
  const { value: posted } = await run(['post', '--from', builder, '--to', critic, 'read me'], '', asBuilder);
  const readOf = async () => (await run(['facts', posted.id, '--as', critic], '', asCritic)).value.read;
  forwarder.kill('SIGSTOP');
  try {
    const { status } = await runCommand('board-read', ['--as', critic, '--harness', 'codex', '--timeout', '1500'], { ...env, ...asCritic }, { stdin: harnessEvent('codex', 'UserPromptSubmit', { prompt: frameShown(posted, { from: builder, text: 'read me', verifiedBy: 'credential' }) }) });
    assert.deepEqual([status, await readOf()], [0, undefined]);
  } finally {
    forwarder.kill('SIGCONT');
  }
  await eventually(t.signal, readOf, (read) => typeof read === 'string', 'the forwarder records the read once it goes on');
});

test("board-read whose credential is another member's, or was revoked, tells its Codex user the board refused it not-granted, exit 0, rather than answering that each message is", async (t) => {
  const { server, run, env, grants, keep } = await installation(t);
  const keeperOf = async (member) => (await keep(JSON.stringify((await run(['issue', '--as', member, '--grants', grants], server.signingSeed)).value))).first.keeper;
  const [another, revoked] = [await keeperOf(builder), await keeperOf(critic)];
  const keys = JSON.stringify({ signingKey: server.signingSeed, operatorKey: server.operatorSeed, system: server.system });
  assert.equal((await run(['revoke', '--as', critic], keys)).status, 0);
  const message = BoardId.fresh(systemClock).toString();
  const shown = frameShown({ id: message, thread: message }, { from: builder, text: 'handed over', verifiedBy: 'credential' });
  for (const keeper of [another, revoked]) {
    const refused = await runCommand('board-read', ['--as', critic, '--harness', 'codex'], { ...env, BOARD_KEEPER: keeper }, { stdin: harnessEvent('codex', 'UserPromptSubmit', { prompt: shown }) });
    assert.deepEqual([refused.status, JSON.parse(refused.stdout).systemMessage.startsWith('agent-board: the board refused a read of yours, not-granted: ')], [0, true], refused.stdout);
  }
});

test("board-read for a member dropped from the grants tables, its credential still valid, tells its Codex user the board's reason for the member, exit 0, rather than answering that each message is", async (t) => {
  const { server, run, env, grants, forward, keep } = await installation(t);
  await forward();
  const asMember = async (member) => ({ BOARD_KEEPER: (await keep(JSON.stringify((await run(['issue', '--as', member, '--grants', grants], server.signingSeed)).value))).first.keeper });
  const [asBuilder, asCritic] = [await asMember(builder), await asMember(critic)];
  const shown = [];
  for (const text of ['one', 'two']) {
    const { value } = await run(['post', '--from', builder, '--to', critic, text], '', asBuilder);
    shown.push(frameShown(value, { from: builder, text, verifiedBy: 'credential' }));
  }
  const { [critic]: dropped, ...members } = GRANTS.members;
  assert.ok(dropped);
  await writeFile(path.join(grants, 'members.json'), JSON.stringify({ ...GRANTS, members }));
  const refused = await runCommand('board-read', ['--as', critic, '--harness', 'codex'], { ...env, ...asCritic }, { stdin: harnessEvent('codex', 'UserPromptSubmit', { prompt: shown.join('\n') }) });
  assert.deepEqual([refused.status, JSON.parse(refused.stdout).systemMessage], [0, `agent-board: the board refused a read of yours, not-granted: ${critic} is not a member the grants define; put that right, and the read, kept on this machine, is asked for again by itself`]);
});

/** A connection as the board account's own user, for what a case writes or changes on the server itself. */
async function adminOf(t, { url, admin }) {
  const nc = await connect({ servers: url, authenticator: credsAuthenticator(new TextEncoder().encode(admin)) });
  t.after(() => nc.close());
  return nc;
}

/** The board's streams made again by the account's own user, holding `records` from their subjects to their texts and no others, as a board another build made holds its own. */
async function streamsMadeAgainHolding(admin, records) {
  const jsm = await jetstreamManager(admin);
  for (const stream of streams()) {
    await jsm.streams.delete(stream.name);
    await jsm.streams.add(stream);
  }
  for (const [subject, text] of Object.entries(records)) await jetstream(admin).publish(subject, text);
}

const refusedFor = (member) => SUBJECTS.refused(MemberId.parse(member), requestFileName({ message: BoardId.fresh(systemClock) }));

const oneRefusal = () => ({ [refusedFor(builder)]: JSON.stringify({ code: 'not-granted', why: 'no' }) });

for (const [what, records] of [
  ['that names no form, as an earlier build left it,', oneRefusal()],
  ['that names another form', { [SUBJECTS.form]: 'another', ...oneRefusal() }],
]) {
  test(`a board ${what} is refused whole as its forwarder starts, its members' posts answered no-forwarder, and the steps the refusals name make a board that delivers, under the same configuration`, async (t) => {
    const { server, env, run, grants, keep } = await installation(t);
    const keeperOf = async (member, signingSeed) => ({ BOARD_KEEPER: (await keep(JSON.stringify((await run(['issue', '--as', member, '--grants', grants], signingSeed)).value))).first.keeper });
    await streamsMadeAgainHolding(await adminOf(t, server), records);
    const forwarded = await run(['forward', '--watch', '20', '--grants', grants], server.signingSeed);
    assert.deepEqual([forwarded.status, forwarded.value.refused], [1, 'bad-record'], JSON.stringify(forwarded.value));
    assert.match(forwarded.value.why, /run `board provision`, which .* says how to start a new board/);
    const provisioned = await run(['provision'], server.admin);
    assert.deepEqual([provisioned.status, provisioned.value.refused], [1, 'bad-record'], JSON.stringify(provisioned.value));
    assert.match(provisioned.value.why, /new account.*`issuer`.*`board provision`.*signing key.*`board issue`.*`board keep`/);
    const before = await run(['post', '--from', builder, '--to', critic, 'waits'], '', await keeperOf(builder, server.signingSeed));
    assert.deepEqual([before.status, before.value.queued], [0, 'no-forwarder'], JSON.stringify(before.value));

    const { server: made } = await installation(t, { provisioned: false });
    await writeFile(env.BOARD_CONFIG, JSON.stringify({ adapter: 'nats', server: made.url, issuer: made.account }));
    assert.equal((await run(['provision'], made.admin)).status, 0);
    const asBuilder = await keeperOf(builder, made.signingSeed);
    const { value: waiting } = await run(['post', '--from', builder, '--to', critic, 'on the new board'], '', asBuilder);
    const passed = await runCommand('board', ['forward', '--grants', grants], env, { stdin: made.signingSeed });
    assert.equal(passed.status, 0, passed.stdout + passed.stderr);
    assert.equal(typeof (await run(['facts', waiting.id, '--as', builder], '', asBuilder)).value.delivered, 'string');
  });
}

test('a board whose provisioning was cut short is refused as its forwarder starts, and provisioning it again, as the refusal says, makes a board its forwarder serves', async (t) => {
  const { server, run, grants, forward } = await installation(t, { provisioned: false });
  const jsm = await jetstreamManager(await adminOf(t, server));
  for (const stream of streams()) await jsm.streams.add(stream);
  const { status, value } = await run(['forward', '--grants', grants], server.signingSeed);
  assert.deepEqual([status, value.refused], [1, 'bad-record'], JSON.stringify(value));
  assert.match(value.why, /run `board provision`, which finishes a board/);
  assert.deepEqual(await run(['provision'], server.admin), { status: 0, value: { provisioned: server.url } });
  await forward();
});

test("what the forwarder cannot read, of a message, a request, a refusal or whom credentials were issued to, refuses at most the request that meets it, is said in its output, and the same forwarder goes on to deliver its members' posts", async (t) => {
  const { server, run, grants, forward, keep } = await installation(t);
  const keeperOf = async (member) => ({ BOARD_KEEPER: (await keep(JSON.stringify((await run(['issue', '--as', member, '--grants', grants], server.signingSeed)).value))).first.keeper });
  const [asBuilder, asCritic] = [await keeperOf(builder), await keeperOf(critic)];
  const [refusedBefore, damagedParent, absentParent] = Array.from({ length: 3 }, () => BoardId.fresh(systemClock));
  const addressOf = (id) => SUBJECTS.post({ to: MemberId.parse(critic), id, from: MemberId.parse(builder) });
  const js = jetstream(await adminOf(t, server));
  await js.publish(SUBJECTS.refused(MemberId.parse(builder), requestFileName({ message: refusedBefore })), JSON.stringify({ code: 'not-granted', why: 'no' }));
  for (const id of [damagedParent, absentParent]) await js.publish(SUBJECTS.id(id), addressOf(id).slice('board.post.'.length));
  await js.publish(addressOf(damagedParent), 'not a record');
  await js.publish('$KV.issued.no/member.=.UX', '');
  const { output } = await forward();
  const meetingOne = [
    [await run(['post', '--from', builder, '--to', critic, '--id', refusedBefore.toString(), 'again'], '', asBuilder), 'bad-record'],
    [await run(['post', '--from', critic, '--to', builder, '--reply-to', damagedParent.toString(), 'a reply'], '', asCritic), 'bad-record'],
    [await run(['post', '--from', critic, '--to', builder, '--reply-to', absentParent.toString(), 'a reply'], '', asCritic), 'unknown-parent'],
  ];
  for (const [{ status, value }, code] of meetingOne) assert.deepEqual([status, value.refused], [1, code], JSON.stringify(value));
  await js.publish(SUBJECTS.request(MemberId.parse(orchestrator), 0), 'x', { headers: UNREADABLE_HEADERS });
  const others = [await run(['post', '--from', builder, '--to', critic, 'under another id'], '', asBuilder), await run(['post', '--from', critic, '--to', builder, 'no reply'], '', asCritic)];
  for (const { status, value } of others) assert.deepEqual([status, Object.keys(value).sort()], [0, ['id', 'thread']], JSON.stringify(value));
  const lines = (await readFile(output, 'utf8')).trimEnd().split('\n').map((line) => JSON.parse(line));
  const said = lines.flatMap(({ unreadable, failed }) => [unreadable?.record ?? failed?.at ?? []]).flat();
  assert.deepEqual(said.sort(), [addressOf(damagedParent), `the delivered fact of ${damagedParent}`, SUBJECTS.id(absentParent), '$KV.issued.no/member.=.UX', `a request of ${orchestrator}`].sort(), JSON.stringify(lines));
});

test('what a member is told of a message it may not read, as it replies to it, reads it, or asks for it or its facts, is the same whether the message is intact, damaged or absent, and its id is in use alike where the message is intact or damaged', async (t) => {
  const { server, run, grants, forward, keep } = await installation(t);
  const { value: issued } = await run(['issue', '--as', builder, '--grants', grants], server.signingSeed);
  const asBuilder = { BOARD_KEEPER: (await keep(JSON.stringify(issued))).first.keeper };
  const [from, to] = [critic, orchestrator].map((id) => MemberId.parse(id));
  const js = jetstream(await adminOf(t, server));
  const placed = async (recordsOf) => {
    const id = BoardId.fresh(systemClock);
    const post = SUBJECTS.post({ to, id, from });
    const intact = { [SUBJECTS.id(id)]: post.slice('board.post.'.length), [post]: serialiseRecord(newPost({ id, from, to, text: 'SECRET words', verifiedBy: 'credential', at: '2026-12-08T10:00:00.000Z', threadOf: () => undefined })) };
    for (const [subject, text] of Object.entries(recordsOf(intact, { id, post }))) if (text !== undefined) await js.publish(subject, text);
    return id.toString();
  };
  await forward();
  const answersAbout = async (id) => {
    const asked = [];
    for (const args of [['post', '--from', builder, '--to', critic, '--reply-to', id, 'a reply'], ['read', id, '--as', builder], ['facts', id, '--as', builder], ['show', id, '--as', builder]]) asked.push(await run(args, '', asBuilder));
    return JSON.stringify(asked).replaceAll(id, '<id>');
  };
  const underItsId = async (id) => JSON.stringify(await run(['post', '--from', builder, '--to', critic, '--id', id, 'mine'], '', asBuilder)).replaceAll(id, '<id>');
  const intact = await placed((records) => records);
  const toldOfIntact = [await answersAbout(intact), await underItsId(intact)];
  assert.deepEqual(['unknown-parent', 'unknown-message'].map((code) => toldOfIntact[0].includes(code)), [true, true], toldOfIntact[0]);
  assert.match(toldOfIntact[1], /id-reused/);
  for (const [what, recordsOf] of Object.entries({
    'a post that is no record': (records, { post }) => ({ ...records, [post]: 'SECRET words' }),
    'an address that is none': (records, { id }) => ({ ...records, [SUBJECTS.id(id)]: 'SECRET words' }),
    'no post at its address': (records, { post }) => ({ ...records, [post]: undefined }),
  })) {
    const damaged = await placed(recordsOf);
    assert.deepEqual([await answersAbout(damaged), await underItsId(damaged)], toldOfIntact, what);
  }
  assert.equal(await answersAbout(await placed(() => ({}))), toldOfIntact[0], 'a message the board does not hold');
});

test('provision given text that is no credential is refused bad-credential, not as a server out of reach', async (t) => {
  const { run } = await installation(t, { provisioned: false });
  const { status, value } = await run(['provision'], 'not a credentials file');
  assert.deepEqual([status, value.refused], [1, 'bad-credential'], JSON.stringify(value));
});

test('provision with no server at its address is refused no-board, naming the address', async () => {
  const nobodyThere = createServer().listen(0, '127.0.0.1');
  await once(nobodyThere, 'listening');
  const server = `nats://127.0.0.1:${nobodyThere.address().port}`;
  await new Promise((resolve) => nobodyThere.close(resolve));
  const { credential } = await mintUser({ account: ACCOUNT.getPublicKey(), signingSeed: new TextDecoder().decode(ACCOUNT.getSeed()), name: 'installation', permissions: {} });
  await assert.rejects(provision({ server }, { input: credential }, systemTiming), (error) => error instanceof BoardRefusal && error.code === 'no-board' && error.message.includes(server));
});

test('board-read against a server that accepts and never answers ends by its --timeout, its output whole, telling its user in one sentence that the read is kept and the turn not recorded', async (t) => {
  const { env, keep, run, grants, server } = await installation(t);
  const mute = createServer(() => {});
  mute.listen(0, '127.0.0.1');
  await once(mute, 'listening');
  t.after(() => new Promise((closed) => mute.close(closed)));
  const home = await mkdtemp(path.join(tmpdir(), 'board-nats-mute-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = path.join(home, 'config.json');
  await writeFile(config, JSON.stringify({ ...JSON.parse(await readFile(env.BOARD_CONFIG, 'utf8')), server: `nats://127.0.0.1:${mute.address().port}`, leases: { connection: 10 * WATCHDOG_MS } }));
  const kept = await keep(JSON.stringify((await run(['issue', '--as', critic, '--grants', grants], server.signingSeed)).value));
  const shown = { id: BoardId.fresh(systemClock), from: builder, text: 'shown while the board is mute', verifiedBy: 'credential' };
  const prompt = `woken by ${frameShown({ id: shown.id, thread: shown.id }, shown)}`;
  const ended = await runCommand('board-read', ['--as', critic, '--harness', 'claude', '--timeout', '1500'], { ...env, BOARD_CONFIG: config, BOARD_KEEPER: kept.first.keeper, XDG_STATE_HOME: home }, { stdin: harnessEvent('claude', 'UserPromptSubmit', { prompt }) });
  assert.equal(ended.status, 0, ended.stderr);
  assert.match(JSON.parse(ended.stdout).systemMessage, /^agent-board: a read of yours is not written yet, as .*; it is kept on this machine and asked for again by itself; for the same reason, the start of your turn was not recorded; the turn's next event that the board records starts it$/, 'ended within the watchdog, its connection lease ten times longer');
});
