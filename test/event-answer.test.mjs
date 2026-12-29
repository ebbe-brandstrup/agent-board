import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { CONTRIBUTION_ORDER, composeEventAnswer, serialiseAgyAnswer } from '../src/agy/event-answer.mjs';
import { agyHook } from '../src/agy/hooks.mjs';
import { memberIdentity } from '../src/agy/member-brief.mjs';
import { receiverCommand, startInstruction, stopInstruction } from '../src/agy/receiver-command.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { keptHeld } from './support/values/receiver/kept-reads.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test('A6 contributions compose in fixed CONTRIBUTION_ORDER regardless of input order, with absent or empty contributions leaving the rest untouched', () => {
  assert.deepEqual(CONTRIBUTION_ORDER, ['turn', 'brief', 'conversation', 'receiver', 'declared-text']);

  const composed = composeEventAnswer([
    undefined,
    { part: 'declared-text', text: 'declared body', stderr: 'declared warn\n' },
    null,
    { part: 'receiver', text: 'start receiver', decision: 'continue', stderr: 'receiver warn\n' },
    { part: 'turn', text: '', stderr: 'turn warn\n', gaveUp: true },
    { part: 'conversation', text: 'this prompt is m1', stderr: 'conversation warn' },
    { part: 'brief', text: 'you are run/critic', stderr: 'brief warn' },
  ]);

  assert.deepEqual(composed, {
    text: 'you are run/critic\n\nthis prompt is m1\n\nstart receiver\n\ndeclared body',
    decision: 'continue',
    stderr: 'turn warn\nbrief warn\nconversation warn\nreceiver warn\ndeclared warn\n',
    gaveUp: true,
  });

  const empty = composeEventAnswer([
    undefined,
    null,
    { part: 'brief', text: undefined, decision: undefined, stderr: undefined, gaveUp: undefined },
    { part: 'receiver', text: '', stderr: '' },
  ]);

  assert.deepEqual(empty, {
    text: undefined,
    decision: undefined,
    stderr: '',
    gaveUp: false,
  });
});

test('A6 composing refuses non-array input, non-object entries, unknown parts, duplicate parts, or multiple decisions', () => {
  for (const invalid of [null, undefined, 'brief', 42, {}]) {
    assert.throws(() => composeEventAnswer(invalid), refusedAs('bad-invocation'), String(invalid));
  }
  for (const entry of ['brief', 42, true]) {
    assert.throws(() => composeEventAnswer([entry]), refusedAs('bad-invocation'), String(entry));
  }
  assert.throws(
    () => composeEventAnswer([{ part: 'unknown', text: 'hi' }]),
    (error) => refusedAs('bad-invocation')(error) && /unknown/.test(error.message),
  );
  assert.throws(
    () => composeEventAnswer([{ part: 'brief', text: 'first' }, { part: 'brief', text: 'second' }]),
    (error) => refusedAs('bad-invocation')(error) && /brief/.test(error.message),
  );
  assert.throws(
    () => composeEventAnswer([{ part: 'turn' }, { part: 'turn', text: 'again' }]),
    refusedAs('bad-invocation'),
  );
  assert.throws(
    () => composeEventAnswer([
      { part: 'brief', decision: 'continue' },
      { part: 'receiver', decision: 'continue' },
    ]),
    (error) => refusedAs('bad-invocation')(error) && /decision/.test(error.message),
  );
});

test('A6 serialiseAgyAnswer handles empty, Stop with/without text, non-Stop systemMessage, and refuses invalid combinations', () => {
  assert.equal(serialiseAgyAnswer('SessionStart', composeEventAnswer([])), '{}');
  assert.equal(serialiseAgyAnswer('PreInvocation', composeEventAnswer([])), '{}');
  assert.equal(serialiseAgyAnswer('PostInvocation', composeEventAnswer([])), '{}');
  assert.equal(serialiseAgyAnswer('Stop', composeEventAnswer([])), '{}');

  const stopWithReason = composeEventAnswer([
    { part: 'receiver', decision: 'continue', text: 'start the receiver now' },
  ]);
  assert.deepEqual(JSON.parse(serialiseAgyAnswer('Stop', stopWithReason)), {
    decision: 'continue',
    reason: 'start the receiver now',
  });

  const stopDecisionOnly = composeEventAnswer([
    { part: 'receiver', decision: 'continue' },
  ]);
  assert.deepEqual(JSON.parse(serialiseAgyAnswer('Stop', stopDecisionOnly)), {
    decision: 'continue',
  });

  const stopTextOnly = composeEventAnswer([
    { part: 'receiver', text: 'reason without decision' },
  ]);
  assert.throws(
    () => serialiseAgyAnswer('Stop', stopTextOnly),
    (error) => refusedAs('bad-invocation')(error) && /decision/.test(error.message),
  );

  const startComposed = composeEventAnswer([
    { part: 'receiver', text: 'start receiver' },
    { part: 'brief', text: 'you are run/critic' },
  ]);
  assert.deepEqual(JSON.parse(serialiseAgyAnswer('SessionStart', startComposed)), {
    injectSteps: [{ systemMessage: { systemMessage: 'you are run/critic\n\nstart receiver' } }],
  });
  assert.deepEqual(JSON.parse(serialiseAgyAnswer('PreInvocation', startComposed)), {
    injectSteps: [{ systemMessage: { systemMessage: 'you are run/critic\n\nstart receiver' } }],
  });

  for (const eventName of ['SessionStart', 'PreInvocation', 'PostInvocation']) {
    assert.throws(
      () => serialiseAgyAnswer(eventName, stopWithReason),
      (error) => refusedAs('bad-invocation')(error) && /decision/.test(error.message),
      eventName,
    );
  }
});

test('A7 agyHook answers pre-invocation, post-invocation and stop with their expected agy result shapes and turn-before-receiver stderr order', async () => {
  const critic = MemberId.parse('run/critic');
  const pluginRoot = '/plugins/agent-board';
  const conversationId = 'conversation-a7';
  const env = { BOARD_MEMBER: critic.toString(), PLUGIN_ROOT: pluginRoot };
  const start = msOfTime('2026-12-10T00:00:00.000Z');
  const clock = virtualClock(start);
  const agyProcess = Object.freeze({ host: 'the-host', pid: 4242, startedAt: '1797064718.853488' });
  const id = BoardId.fresh(systemClock);
  const shown = { id, from: MemberId.parse('run/builder'), thread: id, text: 'hello', verifiedBy: 'credential' };
  const transcript = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'hi' }),
    JSON.stringify({ step_index: 1, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: framed(shown, { reader: critic }) }),
  ].join('\n') + '\n';

  const files = { '/transcript': transcript };
  const markedRead = [];
  const port = {
    recordLayer: async () => {},
    members: async () => [],
    ownPresence: async () => ({ present: false, receiverAttached: false, receiverEnded: false }),
    startRun: async () => {},
    conversationsUnder: async () => ({ prompted: [], holding: [] }),
    markRead: async (messageId, member) => { markedRead.push([messageId.toString(), member.toString()]); return { recorded: true }; },
  };
  const io = {
    board: async () => ({ port, timing: { clock: virtualClock(start), leases: { turn: 600_000 } } }),
    port: async () => port,
    keptReads: async () => keptHeld(),
    begunTurns: async () => keptHeld(),
    clock,
    readFile: async (file) => {
      if (files[file] !== undefined) return files[file];
      throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
    },
    writeFile: async (file, text) => { files[file] = text; },
    harnessProcess: async () => agyProcess,
    eventTime: async () => start - 100,
    entriesOf: () => async () => [],
    detach: async () => ({ serving: true }),
  };
  const baseEvent = { conversationId, rootConversationId: conversationId, transcriptPath: '/transcript', artifactDirectoryPath: '/artifacts' };

  const command = receiverCommand({ pluginRoot, member: critic.toString() });
  const brief = memberIdentity({ member: critic, boardCommand: `${pluginRoot}/board.mjs` });

  const pre = await agyHook('pre-invocation', { env, input: JSON.stringify({ ...baseEvent, hookEventName: 'PreInvocation', initialNumSteps: 0, invocationNum: 0 }), io });
  assert.deepEqual([JSON.parse(pre.stdout), pre.stderr], [{ injectSteps: [{ systemMessage: { systemMessage: `${brief}\n\n${startInstruction(command)}` } }] }, '']);

  const preLater = await agyHook('pre-invocation', { env, input: JSON.stringify({ ...baseEvent, hookEventName: 'PreInvocation', initialNumSteps: 1, invocationNum: 1 }), io });
  assert.deepEqual(preLater, { stdout: '{}', stderr: '' });

  const post = await agyHook('post-invocation', { env, input: JSON.stringify({ ...baseEvent, hookEventName: 'PostInvocation', initialNumSteps: 2 }), io });
  assert.deepEqual(post, { stdout: '{}', stderr: '' });
  assert.deepEqual(markedRead, [[id.toString(), 'run/critic']]);

  delete files['/artifacts/scratch/agent-board-kept-by-hooks.json'];
  const stop = await agyHook('stop', { env, input: JSON.stringify({ ...baseEvent, hookEventName: 'Stop', continuationActive: false, fullyIdle: true }), io });
  assert.deepEqual([JSON.parse(stop.stdout), stop.stderr], [{ decision: 'continue', reason: stopInstruction(command) }, '']);

  const fault = async () => { throw new Error('board down'); };
  const failedStop = await agyHook('stop', {
    env,
    input: JSON.stringify({ ...baseEvent, hookEventName: 'Stop', continuationActive: false, fullyIdle: true }),
    io: { ...io, board: fault, port: fault },
  });
  assert.equal(failedStop.stdout, '{}');
  assert.match(failedStop.stderr, /^board-agy-hook stop: the end of your turn was not recorded, as board down; .*\nboard-agy-hook stop: board down\n$/);
});
