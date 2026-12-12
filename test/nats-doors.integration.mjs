import { test, eventually, NO_CASE, settles } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { commandPath } from './support/places/commands.mjs';
import { runBoard, startSupervised, valueOf } from './support/places/run-board.mjs';
import { startNatsServer } from './support/places/nats/server.mjs';
import { startForwarder } from './support/places/nats/board-factory.mjs';

const { builder, critic } = MEMBERS;

/** A NATS installation as its operator sees it: a server, its configuration, and a grants folder. */
async function installation(t, options) {
  const server = await startNatsServer(options);
  const home = await mkdtemp(path.join(tmpdir(), 'board-nats-doors-'));
  t.after(async () => {
    await server.stop();
    await rm(home, { recursive: true, force: true });
  });
  const config = path.join(home, 'config.json');
  await writeFile(config, JSON.stringify({ adapter: 'nats', server: server.url, issuer: server.account }));
  const grants = path.join(home, 'grants');
  await mkdir(grants);
  await writeFile(path.join(grants, 'contract.json'), JSON.stringify(GRANTS));
  const env = { ...process.env, BOARD_CONFIG: config, BOARD_KEEPER: '' };
  const run = async (args, input, extra = {}) => valueOf(await runBoard(args, { ...env, ...extra }, { stdin: input }));
  const forward = async () => {
    const forwarder = await startForwarder(env, home, { grantsFolder: grants, signingSeed: server.signingSeed, url: server.url });
    t.after(forwarder.stop);
    return forwarder;
  };
  return { server, env, grants, run, forward };
}

/** Runs `board keep` with `credential` on its standard input, and resolves once it names its socket; `stop` ends it as a session's end would, so it removes its folder. */
async function keeper(env, credential) {
  const started = await startSupervised(process.execPath, [commandPath('board'), 'keep'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const { supervisor } = started;
  supervisor.stdin.end(credential);
  let output = '';
  supervisor.stdout.setEncoding('utf8');
  supervisor.stdout.on('data', (chunk) => { output += chunk; });
  const closed = once(supervisor, 'close');
  const ended = () => supervisor.exitCode !== null || supervisor.signalCode !== null;
  await eventually(NO_CASE, () => output, (written) => written.includes('\n') || ended(), 'the keeper names its socket, or exits');
  const first = JSON.parse(output.split('\n')[0]);
  return {
    first,
    stop: async () => {
      started.kill('SIGTERM');
      const [status] = await settles(NO_CASE, closed, `the keeper ${started.pid} exits on SIGTERM`);
      return { status, last: JSON.parse(output.trimEnd().split('\n').at(-1)) };
    },
  };
}

test("an issued credential, kept by `board keep`, lets the member's commands post as that member, and the keeper's socket goes when it stops", async (t) => {
  const { server, run, grants, env, forward } = await installation(t);
  await forward();
  const issued = await run(['issue', '--as', builder, '--grants', grants], server.signingSeed);
  assert.deepEqual([issued.status, issued.value.member], [0, builder]);
  const kept = await keeper(env, JSON.stringify(issued.value));
  t.after(kept.stop);
  assert.equal(kept.first.keeping, builder);
  const posted = await run(['post', '--from', builder, '--to', critic, 'through the keeper'], '', { BOARD_KEEPER: kept.first.keeper });
  assert.deepEqual([posted.status, Object.keys(posted.value).sort()], [0, ['id', 'thread']]);
  assert.deepEqual(await kept.stop(), { status: 0, last: { stopped: kept.first.keeper } });
  await assert.rejects(stat(path.dirname(kept.first.keeper)), { code: 'ENOENT' });
});

test('a keeper refuses input that is not an issued credential of the configured account, exit 1', async (t) => {
  const { run } = await installation(t);
  const refused = await run(['keep'], JSON.stringify({ member: builder, credential: 'not a credential' }));
  assert.deepEqual([refused.status, refused.value.refused], [1, 'bad-credential']);
});

test("revoking a member refuses every credential issued to it until then, and one issued after is honoured", async (t) => {
  const { server, run, grants, env } = await installation(t);
  const issue = async () => (await run(['issue', '--as', builder, '--grants', grants], server.signingSeed)).value;
  const [first, second] = [await keeper(env, JSON.stringify(await issue())), await keeper(env, JSON.stringify(await issue()))];
  t.after(first.stop);
  t.after(second.stop);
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
  const after = await keeper(env, JSON.stringify(await issue()));
  t.after(after.stop);
  assert.deepEqual(await run(['present', critic], '', { BOARD_KEEPER: after.first.keeper }), { status: 0, value: { present: false } });
});

test('provision makes the streams and buckets on a bare installation, which issuing needs, and leaves them as they are when run again', async (t) => {
  const { server, run, grants, env, forward } = await installation(t, { provisioned: false });
  const bare = await run(['issue', '--as', builder, '--grants', grants], server.signingSeed);
  assert.equal(bare.status, 1);
  assert.deepEqual(await run(['provision'], server.admin), { status: 0, value: { provisioned: server.url } });
  await forward();
  const kept = await keeper(env, JSON.stringify((await run(['issue', '--as', builder, '--grants', grants], server.signingSeed)).value));
  t.after(kept.stop);
  const asBuilder = { BOARD_KEEPER: kept.first.keeper };
  const posted = await run(['post', '--from', builder, '--to', critic, 'now'], '', asBuilder);
  assert.equal(posted.status, 0);
  assert.deepEqual(await run(['provision'], server.admin), { status: 0, value: { provisioned: server.url } });
  assert.equal(typeof (await run(['facts', posted.value.id, '--as', builder], '', asBuilder)).value.delivered, 'string');
});

test("a member's listen waiting on the board settles as no-board, exit 1, once the member is revoked", async (t) => {
  const { server, run, grants, env } = await installation(t);
  const kept = await keeper(env, JSON.stringify((await run(['issue', '--as', critic, '--grants', grants], server.signingSeed)).value));
  t.after(kept.stop);
  const listening = run(['listen', '--as', critic, '--timeout', '60000'], '', { BOARD_KEEPER: kept.first.keeper });
  const keys = JSON.stringify({ signingKey: server.signingSeed, operatorKey: server.operatorSeed, system: server.system });
  assert.equal((await run(['revoke', '--as', critic], keys)).status, 0);
  const { status, value } = await listening;
  assert.deepEqual([status, value.refused], [1, 'no-board']);
});
