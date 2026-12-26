import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { PI_EVENTS, readEndMeans, receiverEndMeans, stateEndMeans, stepTaken, stepsOn, turnEndMeans } from '../src/pi/steps.mjs';
import { NOT_ON_THE_BOARD } from '../src/receiver/session-member.mjs';
import { recordingOf } from './support/values/harness-events.mjs';

const ok = (stdout) => ({ status: 0, signal: null, stdout, stderr: '' });
const refused = (stderr) => ({ status: 1, signal: null, stdout: '', stderr });
const killedBy = (signal) => ({ status: null, signal, stdout: '', stderr: '' });
const userMessage = { message: { role: 'user', content: 'a prompt' } };

test("the extension handles pi's session start, its input, a turn's beginning, its messages' start, the events pi's row maps, its end, and the events a read is decided on", () => {
  assert.deepEqual([...PI_EVENTS].sort(), ['agent_settled', 'agent_start', 'before_agent_start', 'context', 'input', 'message_end', 'message_start', 'session_shutdown', 'session_start', 'turn_start']);
});

test("a session's start runs its receiver with the reason pi gives, and records nothing", () => {
  assert.deepEqual(stepsOn('session_start', { reason: 'resume' }), [{ step: 'start-receiver', args: ['--session-start', 'resume'] }]);
});

test("a user message entering the conversation runs the next receiver; a message of any other role, pi 1.10.0's system prompt among them, runs none", () => {
  assert.deepEqual(stepsOn('message_start', userMessage), [{ step: 'start-receiver', args: [] }]);
  assert.deepEqual(stepsOn('message_start', recordingOf('pi', 'message_start-system').event), []);
});

test("each event pi's row maps to the turn is recorded; the turn's end is recorded, and then its receiver runs, named for the event, and the turn is filed", () => {
  assert.deepEqual(stepsOn('agent_start', {}), [{ step: 'record-state' }]);
  assert.deepEqual(stepsOn('turn_start', {}), [{ step: 'record-state' }]);
  assert.deepEqual(stepsOn('agent_settled', {}), [{ step: 'record-state' }, { step: 'start-receiver', args: ['--event', 'agent_settled'] }, { step: 'file-turn' }]);
});

test("the turn's end has board-state release the wakes to hand again, separated by commas, before its receiver runs, and only where there are some", () => {
  assert.deepEqual(stepsOn('agent_settled', {}, { handAgain: ['m1', 'm2'] }), [{ step: 'record-state', args: ['--hand-again', 'm1,m2'] }, { step: 'start-receiver', args: ['--event', 'agent_settled'] }, { step: 'file-turn' }]);
  assert.deepEqual(stepsOn('agent_settled', {}, { handAgain: [] }), [{ step: 'record-state' }, { step: 'start-receiver', args: ['--event', 'agent_settled'] }, { step: 'file-turn' }]);
});

test("board-state's answer names the wakes it released, and none where it named none", () => {
  assert.deepEqual(stateEndMeans(ok('{"state":"listening","released":["m1"]}')), { released: ['m1'] });
  assert.deepEqual(stateEndMeans(ok('{"state":"listening"}')), {});
});

test("a prompt is told of where it begins a turn, and where a person types it into one that goes on, which pi begins no turn for", () => {
  assert.deepEqual(stepsOn('before_agent_start', {}), [{ step: 'tell-prompt' }]);
  assert.deepEqual(stepsOn('input', { source: 'interactive', streamingBehavior: 'steer' }), [{ step: 'tell-prompt' }]);
  assert.deepEqual(stepsOn('input', { source: 'interactive' }), []);
  assert.deepEqual(stepsOn('input', { source: 'extension', streamingBehavior: 'followUp' }), []);
});

test("board-turn's answer names what the model is told, and what it said on standard error, or why it refused, is told to the user", () => {
  assert.deepEqual(turnEndMeans(ok('{"kept":true,"context":"your message id is M1"}')), { context: 'your message id is M1' });
  assert.deepEqual(turnEndMeans(ok('{"kept":false}')), {});
  assert.deepEqual(turnEndMeans({ ...ok('{"kept":true}'), stderr: 'board-turn: a post was refused\n' }), { tell: 'agent-board: board-turn: a post was refused' });
  assert.deepEqual(turnEndMeans(refused('board-turn: bad-record: damaged\n')), { tell: 'agent-board: board-turn: bad-record: damaged' });
});

test("a model request and a message's end are given to the read, and nothing else", () => {
  for (const name of ['context', 'message_end']) assert.deepEqual(stepsOn(name, {}), [{ step: 'read' }], name);
});

test("the session's end stops the receivers before it is recorded, whatever its reason", () => {
  for (const reason of ['quit', 'reload']) assert.deepEqual(stepsOn('session_shutdown', { reason }), [{ step: 'stop-receivers' }, { step: 'record-state' }], reason);
});

test("once the session has ended no receiver is started, whatever event asks for one, and every other step is still taken", () => {
  const steps = [{ step: 'start-receiver', args: ['--event', 'agent_settled'] }, { step: 'start-receiver', args: [] }, { step: 'record-state' }, { step: 'read' }, { step: 'stop-receivers' }];
  assert.deepEqual(steps.map((step) => stepTaken(step, { sessionEnded: true })), [false, false, true, true, true]);
  assert.deepEqual(steps.map((step) => stepTaken(step, { sessionEnded: false })), [true, true, true, true, true]);
});

test("a session on no board is told nothing by any of the board's commands, as each answers that it opened no board", () => {
  const offBoard = ok(JSON.stringify(NOT_ON_THE_BOARD));
  assert.deepEqual([receiverEndMeans(offBoard, { sessionEnded: false }), readEndMeans(offBoard), stateEndMeans(offBoard)], [{}, {}, {}]);
});

test('an event the extension does not handle has no steps', () => {
  assert.deepEqual(stepsOn('turn_end', {}), []);
});

test("a receiver that ends with a wake has it sent to the session; one that ends with no text means nothing, as where the session is on no board", () => {
  assert.deepEqual(receiverEndMeans(ok('{"handedOver":["m"],"text":"Message m from run/builder"}'), { sessionEnded: false }), { send: 'Message m from run/builder', ids: ['m'] });
  assert.deepEqual(receiverEndMeans(ok('{"handedOver":[],"ended":"not-armed"}'), { sessionEnded: false }), {});
  assert.deepEqual(receiverEndMeans(ok('not json'), { sessionEnded: false }), {});
});

test("a receiver that refuses is told to the user with its reason, and one ended by a signal the extension did not send with that signal", () => {
  assert.deepEqual(receiverEndMeans(refused('board-receive: no-board: no board here\n'), { sessionEnded: false }), { tell: 'agent-board: board-receive: no-board: no board here' });
  assert.deepEqual(receiverEndMeans(killedBy('SIGKILL'), { sessionEnded: false }), { tell: 'agent-board: the command was ended by SIGKILL' });
});

test("a refusal is told to the user as the door printed it on standard error, every line of it", () => {
  assert.deepEqual(stateEndMeans(refused('board-state: no-board: one line\nand another\n')), { tell: 'agent-board: board-state: no-board: one line\nand another' });
});

test("a receiver that ends after the session's end means nothing, whatever it printed or however it ended", () => {
  for (const ended of [ok('{"text":"a wake"}'), refused('board-receive: no-board: no board here\n'), killedBy('SIGTERM')]) assert.deepEqual(receiverEndMeans(ended, { sessionEnded: true }), {});
});

test("board-read's answer moves the reading; a refusal, a signal or an answer that is no read is told to the user, as what it is", () => {
  assert.deepEqual(readEndMeans(ok('{"read":["a"],"queued":[],"refused":[],"kept":["b"]}')), { answer: { read: ['a'], queued: [], refused: [], kept: ['b'] } });
  assert.deepEqual(readEndMeans({ ...ok('{"read":[],"queued":[],"refused":[],"kept":["b"],"readFailed":"closed"}'), stderr: 'board-read: a read of yours is not written yet, as closed; it is kept on this machine and asked for again by itself\n' }), { answer: { read: [], queued: [], refused: [], kept: ['b'] }, tell: 'agent-board: board-read: a read of yours is not written yet, as closed; it is kept on this machine and asked for again by itself' });
  assert.deepEqual(readEndMeans(refused('board-read: no-board: no board here\n')), { tell: 'agent-board: board-read: no-board: no board here' });
  assert.deepEqual(readEndMeans(killedBy('SIGKILL')), { tell: 'agent-board: the command was ended by SIGKILL' });
  for (const missing of ['read', 'queued', 'refused', 'kept']) {
    const { [missing]: _left, ...answer } = { read: ['a'], queued: [], refused: [], kept: [] };
    assert.deepEqual(readEndMeans(ok(JSON.stringify(answer))), { tell: 'agent-board: board-read answered with no read' }, missing);
  }
});

test("board-state's success means nothing, and its refusal is told to the user", () => {
  assert.deepEqual(stateEndMeans(ok('{"state":"working"}')), {});
  assert.deepEqual(stateEndMeans(refused('board-state: no-board: no board here\n')), { tell: 'agent-board: board-state: no-board: no board here' });
});

test("board-state that succeeded with a sentence for its user, as for an event it gave up on, has it told to the user", () => {
  assert.deepEqual(stateEndMeans({ ...ok('{"unrecorded":"late"}'), stderr: 'board-state: the end of your turn was not recorded, as late\n' }), { tell: 'agent-board: board-state: the end of your turn was not recorded, as late' });
});
