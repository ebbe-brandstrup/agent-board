import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { runSingleCommand } from '../src/command.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { STEP_WAIT_MS } from '../src/receiver/step-wait.mjs';
import { TURN } from '../src/receiver/turn-command.mjs';
import { EMPTY_TURN_RECORD } from '../src/turn-record.mjs';
import { MemberId } from '../src/member-id.mjs';
import { frameShown } from './support/values/frames.mjs';
import { keptHeld } from './support/values/receiver/kept-reads.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';

/** `board-turn` run for `harness`'s `event`, where opening the board does as `board` does; resolves to its answer, how long it took and how often the board was opened. */
async function turnOn(harness, event, board, { args = ['--as', 'run/critic'], begun = keptHeld() } = {}) {
  const clock = virtualClock();
  let opened = 0;
  const io = { env: {}, clock, readStdin: async () => harnessEvent(harness, event), board: () => { opened += 1; return board(); }, harnessProcess: async () => undefined, entriesOf: () => async () => [], begunTurns: async () => begun };
  const startedAt = clock.now();
  const answer = await runSingleCommand('board-turn', TURN, [...args, '--harness', harness], io);
  return { ...answer, took: clock.now() - startedAt, opened };
}

const refusing = (code, why) => async () => { throw new BoardRefusal(code, why); };
const neverAnswers = () => new Promise(() => {});

test('a turn whose prompt came while the board was out of reach is kept on this machine, to be filed later, and none where the member records nobody', async () => {
  const begun = keptHeld();
  await turnOn('claude', 'UserPromptSubmit', refusing('no-board', 'not reached'), { begun });
  assert.deepEqual(begun.ids, [JSON.parse(harnessEvent('claude', 'UserPromptSubmit')).prompt_id]);
  await turnOn('claude', 'UserPromptSubmit', async () => ({ port: { members: async () => [] } }), { begun });
  assert.deepEqual(begun.ids, []);
});

test('a machine that cannot keep the turns that begin tells the agent of its prompt all the same', async () => {
  const cannot = async () => { throw new Error('EACCES'); };
  const port = { members: async () => [{ id: MemberId.parse('owner'), recorded: true }], changeTurn: async (_member, change) => change(EMPTY_TURN_RECORD) };
  const { value } = await turnOn('claude', 'UserPromptSubmit', async () => ({ port }), { begun: { keep: cannot, held: cannot, letGo: cannot, letGoStale: cannot } });
  assert.equal(value.kept, true);
});

for (const harness of ['claude', 'codex']) {
  test(`A42: without a member, board-turn on ${harness} opens no board and prints nothing`, async () => {
    const { opened, exitCode, stdout } = await turnOn(harness, 'UserPromptSubmit', neverAnswers, { args: [] });
    assert.deepEqual([opened, exitCode, stdout], [0, 0, '']);
  });

  test(`A42: at a prompt, a board ${harness}'s door cannot reach holds the prompt back no longer than the step's bound and leaves the hook's answer valid`, async () => {
    const late = await turnOn(harness, 'UserPromptSubmit', neverAnswers);
    assert.deepEqual([late.exitCode, late.stdout, late.gaveUp, late.took], [0, '', true, STEP_WAIT_MS]);
    const unreached = await turnOn(harness, 'UserPromptSubmit', refusing('no-board', 'not reached'));
    assert.deepEqual([unreached.exitCode, unreached.stdout, unreached.value], [0, '', { kept: false, why: 'not reached' }]);
  });

  test(`A42: at a prompt, a board that refuses for good is told to ${harness}'s user, and the hook's answer stays valid`, async () => {
    const { exitCode, stdout } = await turnOn(harness, 'UserPromptSubmit', refusing('bad-record', 'the turn record is damaged'));
    assert.deepEqual([exitCode, JSON.parse(stdout)], [0, { systemMessage: 'agent-board: board-turn: bad-record: the turn record is damaged' }]);
  });
}

/** What `board-turn` answers pi's extension for `prompt`, where the member's turn record is `record`; and what it asked of the board. */
async function toldBeside({ prompt, begins, record = EMPTY_TURN_RECORD }) {
  const called = [];
  const port = { members: () => [{ id: MemberId.parse('owner'), recorded: true }], changeTurn: (_member, change) => { called.push('changeTurn'); return change(record); } };
  const io = { env: {}, clock: virtualClock(), readStdin: async () => JSON.stringify({ turns: [], turn: 't1', prompt, begins }), board: async () => ({ port }), begunTurns: async () => keptHeld() };
  const { value } = await runSingleCommand('board-turn', TURN, ['--as', 'run/critic', '--harness', 'pi', '--event', begins ? 'before_agent_start' : 'input'], io);
  return { ...value, called };
}

test("A42: at a prompt pi's extension gives, the answer holds the id the prompt takes and what the agent is told, and posts nothing", async () => {
  const { ids, context, called } = await toldBeside({ prompt: 'bump node', begins: true });
  assert.equal(ids.length, 1);
  assert.ok(context.includes(`its message id is ${ids[0]}.`));
  assert.deepEqual(called, ['changeTurn']);
});

test("a prompt that is the board's messages alone takes no id, and the agent is told of the owner's asks beside one that begins a turn, and nothing within one", async () => {
  const thread = '01JDQ0000000000000000R0002';
  const record = { ...EMPTY_TURN_RECORD, asks: [{ thread, line: 'bump node' }] };
  const wake = frameShown({ id: '01JDQ0000000000000000R0001', thread }, { from: 'run/builder', text: 'your turn', verifiedBy: 'os-user' });
  const begun = await toldBeside({ prompt: wake, begins: true, record });
  assert.deepEqual([begun.ids, begun.context.includes(thread)], [[], true]);
  assert.deepEqual(await toldBeside({ prompt: wake, begins: false, record }), { kept: true, ids: [], called: ['changeTurn'] });
});

test('an event within a turn opens no board', async () => {
  const { opened, value } = await turnOn('claude', 'PreToolUse', neverAnswers);
  assert.deepEqual([opened, value], [0, { kept: false }]);
});
