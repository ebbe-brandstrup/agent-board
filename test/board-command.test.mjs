import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { openBoard } from '../src/open-board.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { runCommand } from '../src/command.mjs';
import { answerOfRead } from '../src/forwarder/submission.mjs';
import { answerOfPresence } from '../src/member-state.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { timingOf } from '../src/timing.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

/** A board folder and a grants folder no user can make, since `/dev/null` is not a folder. */
const [UNMAKEABLE_BOARD, UNMAKEABLE_GRANTS] = ['/dev/null/board', '/dev/null/grants'];
/** A NATS forwarder's standard input that gives it no signing key, so it never reaches for its server. */
const noSigningKey = async () => { throw new Error('the case gives the forwarder no signing key'); };

test("every board's forwarder takes its grants where its adapter keeps them: a local one refuses --grants, a NATS one needs it", async () => {
  const local = openBoard({ adapter: 'local', folder: UNMAKEABLE_BOARD }, { env: {}, clock: virtualClock() });
  await assert.rejects(local.forward({ grants: UNMAKEABLE_GRANTS, emit: () => {} }), refusedAs('bad-invocation'));
  const nats = openBoard({ adapter: 'nats', server: 'tls://board.example:4222', issuer: 'ABJHLOVMPA4CI6R5KLNGOB4GSLNIY7IOUPAJC4YFNDLQVIOBYQGUWVLA' }, { env: {}, clock: virtualClock() });
  await assert.rejects(nats.forward({ readInput: noSigningKey, emit: () => {} }), refusedAs('bad-invocation'));
});

test('a forwarder given --watch and --idle is run with both', async () => {
  const asked = [];
  const board = async () => ({ forward: async (options) => { asked.push(options); return { stopped: 'x' }; } });
  const { exitCode } = await runCommand(['forward', '--watch', '200', '--idle', '1000'], { board, readStdin: async () => '' });
  assert.deepEqual([exitCode, asked.map(({ watch, idle }) => ({ watch, idle }))], [0, [{ watch: 200, idle: 1000 }]]);
});

test("a keeper and the installation's doors run only on a NATS board: elsewhere each is refused as not-supported, exit 1", async () => {
  for (const args of [['keep'], ['issue', '--as', 'run/critic', '--grants', 'grants'], ['revoke', '--as', 'run/critic'], ['provision']]) {
    const { exitCode, value } = await runCommand(args, { board: async () => ({ port: {} }), readStdin: async () => '' });
    assert.deepEqual([exitCode, value.refused], [1, 'not-supported'], args[0]);
    assert.match(value.why, /NATS board/, args[0]);
  }
});

test("a heartbeat without --ttl keeps its member present for the board's presence lease, and with --ttl for that time", async () => {
  const asked = [];
  const io = { board: async () => ({ port: { heartbeat: async (as, ttl) => { asked.push([String(as), ttl]); return { until: 'later' }; } }, timing: timingOf({ presence: 4321 }, virtualClock()) }) };
  await runCommand(['heartbeat', '--as', 'run/critic'], io);
  await runCommand(['heartbeat', '--as', 'run/critic', '--ttl', '99'], io);
  assert.deepEqual(asked, [['run/critic', 4321], ['run/critic', 99]]);
});

test('board heartbeat prints the presence the port answers, whatever it is, and nothing it asked for', async () => {
  for (const answered of [{ present: true, until: '2026-12-01T10:00:00.000Z' }, { present: false }]) {
    const io = { board: async () => ({ port: { heartbeat: async () => answered }, timing: timingOf({}, virtualClock()) }) };
    assert.deepEqual(await runCommand(['heartbeat', '--as', 'run/critic'], io), { exitCode: 0, value: answerOfPresence(answered) }, JSON.stringify(answered));
  }
});

test('board present prints whether the member is present and what an absence means, and nothing of its receiver or session', async () => {
  for (const present of [true, false]) {
    const port = { present: async () => ({ present, receiver: 'r', session: 's', harness: {} }) };
    assert.deepEqual(await runCommand(['present', 'run/critic'], { port: async () => port }), { exitCode: 0, value: answerOfPresence({ present }) });
  }
});

test('board read prints a read that waits with why and what it means, and one the board holds alone', async () => {
  const id = '01ARYZ6S41TSV4RRFFQ69G5FAV';
  for (const marked of [{ recorded: true }, { recorded: false, queued: 'no-forwarder' }]) {
    const { exitCode, value } = await runCommand(['read', id, '--as', 'run/critic'], { port: async () => ({ markRead: async () => marked }) });
    assert.deepEqual([exitCode, { ...value, read: value.read.toString() }], [0, answerOfRead(id, marked)]);
  }
});

test("board state prints the member's state and since as the port gives them, for the member named", async () => {
  const asked = [];
  const port = { memberState: async (member) => { asked.push(String(member)); return { state: 'listening', since: '2026-12-01T10:00:00.000Z' }; } };
  const { exitCode, value } = await runCommand(['state', 'run/critic'], { port: async () => port });
  assert.deepEqual([exitCode, value, asked], [0, { state: 'listening', since: '2026-12-01T10:00:00.000Z' }, ['run/critic']]);
});
