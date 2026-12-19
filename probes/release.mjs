#!/usr/bin/env node
/**
 * The release probe: runs the one-file build the way a tool that vendors it does, from a copy of
 * `dist/` in a temporary folder outside the checkout, against a board in that folder, and checks
 * one exchange end to end. A forwarder (or, for `nats`, a NATS server, the installation's
 * credentials and a forwarder), two members posting, a receiver handing the message over through a
 * stand-in Claude Code session, read written by that session's prompt event, the reply, `board
 * facts` showing delivered, read and answered, and the recorder's SQLite view holding the thread.
 *
 * Usage: `node probes/release.mjs local|nats`. It prints one JSON line for each thing it used and
 * each command's answer, then `{ "probe": "passed" }` and exits 0, or `{ "probe": "failed", "why" }`
 * and exits 1. It removes its folder and stops every process it started, whatever the outcome.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { loadSqlite } from '../src/local/sqlite.mjs';

const CHECKOUT = fileURLToPath(new URL('..', import.meta.url));
const COMMANDS = Object.keys(JSON.parse(readFileSync(path.join(CHECKOUT, 'package.json'), 'utf8')).bin);
const STAND_IN = path.join(CHECKOUT, 'test', 'support', 'places', 'harness', 'stand-in-claude.mjs');
const MEMBERS = { builder: 'probe/builder', critic: 'probe/critic', recorder: 'probe/recorder' };
const GRANTS = {
  members: {
    [MEMBERS.builder]: { address: [MEMBERS.critic] },
    [MEMBERS.critic]: { address: [MEMBERS.builder] },
    [MEMBERS.recorder]: { read: [MEMBERS.builder, MEMBERS.critic] },
  },
};
/** The longest the whole probe may take before it is failed. */
const PROBE_MS = 120_000;
/** The longest one wait for the board to show something may take. */
const WAIT_MS = 30_000;

const say = (line) => console.log(JSON.stringify(line));
const adapter = process.argv[2];
if (!['local', 'nats'].includes(adapter)) {
  say({ probe: 'failed', why: `name a board to probe: local or nats, not ${JSON.stringify(adapter)}` });
  process.exit(2);
}

const folder = realpathSync(mkdtempSync(path.join(tmpdir(), 'board-release-probe-')));
const started = [];
let outcome;
try {
  outcome = await Promise.race([probe(), sleep(PROBE_MS, undefined, { ref: false }).then(() => { throw new Error(`the probe took longer than ${PROBE_MS} ms`); })]);
} catch (error) {
  outcome = { probe: 'failed', why: error.message };
} finally {
  for (const stop of started.reverse()) await stop().catch(() => {});
  rmSync(folder, { recursive: true, force: true });
}
say({ ...outcome, removed: folder });
process.exit(outcome.probe === 'passed' ? 0 : 1);

async function probe() {
  const bin = vendoredBuild();
  say({ used: { node: process.version, build: bin, commands: COMMANDS, board: adapter } });
  const board = adapter === 'local' ? await localBoard(bin) : await natsBoard(bin);
  const run = (member, command, args, input) => runCommand(path.join(bin, `${command}.mjs`), args, board.envOf(member), input);

  const receiveCommand = `${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(bin, 'board-receive.mjs'))} --as ${MEMBERS.critic} --harness claude`;
  const session = spawnStarted(process.execPath, [STAND_IN, path.join(folder, 'critic-session.events'), receiveCommand], { env: board.envOf(MEMBERS.critic), detached: true });
  say({ started: 'a stand-in Claude Code session for the critic', events: path.join(folder, 'critic-session.events') });

  const asked = expectOk(await run(MEMBERS.builder, 'board', ['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'Ready for review?']), 'the builder posts');
  const read = await until(async () => expectOk(await run(MEMBERS.critic, 'board', ['facts', asked.id, '--as', MEMBERS.critic]), 'facts'), (facts) => facts.read !== undefined, 'the critic\'s session reads the message');
  say({ read });
  const prompted = readFileSync(path.join(folder, 'critic-session.events'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).find(({ event }) => event === 'prompt');
  if (!prompted?.prompt?.includes(`Message ${asked.id} on thread ${asked.thread} from ${MEMBERS.builder}`)) throw new Error(`the session's prompt does not hold the message's frame: ${JSON.stringify(prompted)}`);
  say({ prompted: prompted.prompt.split('\n').find((line) => line.includes(`Message ${asked.id}`)) });
  await session.stop();

  const answered = expectOk(await run(MEMBERS.critic, 'board', ['post', '--from', MEMBERS.critic, '--to', MEMBERS.builder, '--reply-to', asked.id, 'Reviewed: go ahead.']), 'the critic replies');
  const facts = expectOk(await run(MEMBERS.builder, 'board', ['facts', asked.id, '--as', MEMBERS.builder]), 'facts of the question');
  if (!['delivered', 'read', 'answered'].every((kind) => typeof facts[kind] === 'string')) throw new Error(`board facts does not show delivered, read and answered: ${JSON.stringify(facts)}`);

  const view = path.join(folder, 'board.sqlite');
  expectOk(await run(MEMBERS.recorder, 'board-recorder', ['--as', MEMBERS.recorder, ...board.viewArguments(view)]), 'the recorder records');
  const thread = await threadInView(view, asked.thread);
  if (JSON.stringify(thread) !== JSON.stringify([asked.id, answered.id])) throw new Error(`the view's thread is ${JSON.stringify(thread)}, not the question and its answer`);
  say({ wrote: { view, thread } });
  return { probe: 'passed', board: adapter };
}

/** A copy of the one-file build, its command files alone, in the probe's folder. */
function vendoredBuild() {
  const bin = path.join(folder, 'vendored');
  mkdirSync(bin);
  for (const name of COMMANDS) copyFileSync(path.join(CHECKOUT, 'dist', `${name}.mjs`), path.join(bin, `${name}.mjs`));
  return bin;
}

async function localBoard(bin) {
  const boardFolder = path.join(folder, 'board');
  const config = path.join(folder, 'config.json');
  writeFileSync(config, JSON.stringify({ adapter: 'local', folder: boardFolder, wakeInterval: 250 }));
  mkdirSync(path.join(boardFolder, 'grants'), { recursive: true });
  writeFileSync(path.join(boardFolder, 'grants', 'probe.json'), JSON.stringify(GRANTS));
  const env = { ...process.env, BOARD_CONFIG: config };
  await startedForwarder(bin, ['forward', '--watch', '100'], env, '');
  say({ used: { config, grants: path.join(boardFolder, 'grants', 'probe.json') } });
  return { envOf: () => env, viewArguments: () => [] };
}

async function natsBoard(bin) {
  const { startNatsServer } = await import('../test/support/places/nats/server.mjs');
  const server = await startNatsServer();
  started.push(() => server.stop());
  const config = path.join(folder, 'config.json');
  writeFileSync(config, JSON.stringify({ adapter: 'nats', server: server.url, issuer: server.account, wakeInterval: 250 }));
  const grants = path.join(folder, 'grants');
  mkdirSync(grants);
  writeFileSync(path.join(grants, 'probe.json'), JSON.stringify(GRANTS));
  const env = { ...process.env, BOARD_CONFIG: config };
  say({ used: { natsServer: server.url, config, grants } });
  await startedForwarder(bin, ['forward', '--watch', '100', '--grants', grants], env, server.signingSeed);
  const keepers = {};
  for (const member of Object.values(MEMBERS)) {
    const issued = expectOk(await runCommand(path.join(bin, 'board.mjs'), ['issue', '--as', member, '--grants', grants], env, server.signingSeed), `the credential of ${member}`);
    keepers[member] = await startedKeeper(bin, env, JSON.stringify(issued));
  }
  return { envOf: (member) => ({ ...env, BOARD_KEEPER: keepers[member] }), viewArguments: (view) => ['--view', view] };
}

/** Starts `board forward` and waits for its first line, saying where it forwards. */
async function startedForwarder(bin, args, env, input) {
  const forwarder = spawnStarted(process.execPath, [path.join(bin, 'board.mjs'), ...args], { env, input });
  const first = await forwarder.firstLine();
  if (first.forwarding === undefined) throw new Error(`the forwarder began with ${JSON.stringify(first)}`);
  say({ started: first });
}

/** Starts `board keep` with what `board issue` printed on its input, and resolves to its socket. */
async function startedKeeper(bin, env, issued) {
  const keeper = spawnStarted(process.execPath, [path.join(bin, 'board.mjs'), 'keep'], { env, input: issued });
  const first = await keeper.firstLine();
  if (first.keeper === undefined) throw new Error(`the keeper began with ${JSON.stringify(first)}`);
  say({ started: { keeping: first.keeping } });
  return first.keeper;
}

/**
 * Spawns a process the probe stops at its end, by SIGTERM and then SIGKILL to its process group
 * where it is `detached`, so a stand-in session's receivers go with it.
 */
function spawnStarted(command, args, { env, input = '', detached = false }) {
  const child = spawn(command, args, { env, detached, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.end(input);
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.resume();
  const exited = once(child, 'exit');
  const signal = (name) => {
    try {
      if (detached) process.kill(-child.pid, name);
      else child.kill(name);
    } catch {
      // already ended
    }
  };
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    signal('SIGTERM');
    const ended = await Promise.race([exited.then(() => true), sleep(5000).then(() => false)]);
    if (!ended) signal('SIGKILL');
    await exited;
    if (detached) signal('SIGKILL');
  };
  started.push(stop);
  const firstLine = () => until(async () => stdout, (text) => text.includes('\n') || child.exitCode !== null, `${path.basename(args[0])} ${args[1] ?? ''} to start`).then((text) => {
    if (!text.includes('\n')) throw new Error(`${args.join(' ')} exited before it started`);
    return JSON.parse(text.split('\n')[0]);
  });
  return { stop, firstLine };
}

/** Runs one command to its end, says its answer, and resolves to its exit status and its last JSON value. */
async function runCommand(file, args, env, input = '') {
  const child = spawn(process.execPath, [file, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.end(input);
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const [status] = await once(child, 'close');
  const lines = stdout.split('\n').filter(Boolean);
  const value = lines.length === 0 ? undefined : JSON.parse(lines.at(-1));
  say({ ran: `${path.basename(file)} ${args.filter((arg) => !arg.includes('\n')).join(' ')}`, status, printed: lines.map((line) => JSON.parse(line)).map(withoutCredential), ...(stderr === '' ? {} : { stderr }) });
  return { status, value };
}

/** A credential is the installation's secret, so the probe never prints one. */
function withoutCredential(value) {
  return value?.credential === undefined ? value : { ...value, credential: '(held back)' };
}

function expectOk({ status, value }, what) {
  if (status !== 0) throw new Error(`${what} exited ${status}: ${JSON.stringify(value)}`);
  return value;
}

async function until(probeValue, holds, what) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await probeValue();
    if (holds(value)) return value;
    if (Date.now() >= deadline) throw new Error(`waited ${WAIT_MS} ms for ${what}; last saw ${JSON.stringify(value)}`);
    await sleep(100);
  }
}

function threadInView(view, thread) {
  return loadSqlite().then(({ DatabaseSync }) => {
    const database = new DatabaseSync(view, { readOnly: true });
    try {
      return database.prepare('SELECT id FROM messages WHERE thread = ? ORDER BY at, id').all(thread).map(({ id }) => id);
    } finally {
      database.close();
    }
  });
}
