import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { runSingleCommand } from '../src/command.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { STATE } from '../src/receiver/commands.mjs';
import { timingOf } from '../src/timing.mjs';
import { virtualClock } from './support/values/clock.mjs';

const [M1, M2] = ['01ARYZ6S41TSV4RRFFQ69G5FAV', '01ARYZ6S41TSV4RRFFQ69G5FAW'];

/** `board-state` run for pi's turn end with `args`, on a board whose release of hand-overs is `releaseHandOver`; resolves to its answer's value. */
async function turnEndWith(args, releaseHandOver, { whole = false } = {}) {
  const clock = virtualClock();
  const port = { recordLayer: async () => {}, releaseHandOver, memberState: async () => ({ state: 'listening' }), successorOf: async () => undefined };
  const io = { env: {}, clock, readStdin: async () => '', board: async () => ({ port, timing: timingOf(undefined, clock) }), port: async () => port, eventTime: async () => clock.now(), harnessProcess: async () => undefined };
  const answer = await runSingleCommand('board-state', STATE, ['--as', 'run/critic', '--harness', 'pi', '--session', 'the-session', '--event', 'agent_settled', ...args], io);
  if (whole) return answer;
  return JSON.parse(answer.stdout || 'null') ?? answer.value;
}

test('board-state given messages to hand again releases them from the run of its session once the event is recorded, and names them as released', async () => {
  const asked = [];
  const value = await turnEndWith(['--hand-again', `${M1},${M2}`], async (member, { session, ids }) => { asked.push({ member: member.toString(), session: session.toString(), ids: ids.map(String) }); });
  assert.deepEqual(asked, [{ member: 'run/critic', session: 'the-session', ids: [M1, M2] }]);
  assert.deepEqual([value.state, value.released], ['listening', [M1, M2]]);
});

test('board-state whose release the board refuses still answers the recorded state, names nothing released, so the messages are asked for again, and tells its user why', async () => {
  const answer = await turnEndWith(['--hand-again', M1], async () => { throw new BoardRefusal('no-board', 'the server did not answer'); }, { whole: true });
  const value = JSON.parse(answer.stdout || 'null') ?? answer.value;
  assert.deepEqual([answer.exitCode, value.state, value.released, value.unrecorded], [0, 'listening', [], undefined]);
  assert.match(answer.stderr, /not released.*no-board.*the server did not answer/s);
});

test('board-state whose release fails with an error that is no refusal of the board fails as such an error does', async () => {
  const answer = await turnEndWith(['--hand-again', M1], async () => { throw new TypeError('a fault of our own'); }, { whole: true });
  assert.notEqual(answer.exitCode, 0);
  assert.match(answer.stderr, /a fault of our own/);
});

test('board-state given nothing to hand again releases nothing and names nothing released', async () => {
  let asked = false;
  const value = await turnEndWith([], async () => { asked = true; });
  assert.deepEqual([asked, value.released], [false, undefined]);
});
