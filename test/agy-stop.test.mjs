import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { receiverCommand, stopInstruction } from '../src/agy/receiver-command.mjs';
import { stopDecision } from '../src/agy/stop.mjs';

test('Stop starts a receiver exactly where the member is not present and the agent was not sent back this turn, idle or not', () => {
  const table = [
    [{ continuationActive: false }, false, 'start'],
    [{ continuationActive: false }, true, 'nothing'],
    [{ continuationActive: true }, false, 'nothing'],
    [{ continuationActive: true }, true, 'nothing'],
  ];
  for (const [event, present, decision] of table) {
    for (const fullyIdle of [true, false]) {
      assert.equal(stopDecision({ ...event, fullyIdle }, present), decision, JSON.stringify({ ...event, fullyIdle, present }));
    }
  }
});

test('a second Stop in one turn, after the agent failed to start the receiver, sends nothing, and the next turn sends it again', () => {
  assert.equal(stopDecision({ continuationActive: false }, false), 'start');
  assert.equal(stopDecision({ continuationActive: true }, false), 'nothing');
  assert.equal(stopDecision({ continuationActive: false }, false), 'start');
});

test('the receiver command is the plugin\'s own receiver, as the member, for the agy harness and the conversation, by an absolute path', () => {
  assert.equal(
    receiverCommand({ pluginRoot: '/plugins/agent-board', member: 'run/critic', conversationId: '0b1c-22' }),
    'node /plugins/agent-board/board-receive.mjs --as run/critic --harness agy --session 0b1c-22',
  );
});

test('each part of the receiver command a shell would split or expand is quoted, a quote inside one included', () => {
  const command = receiverCommand({ pluginRoot: "/my plugins/it's $HOME", member: 'run/critic', conversationId: 'a;b' });
  assert.equal(command, "node '/my plugins/it'\\''s $HOME/board-receive.mjs' --as run/critic --harness agy --session 'a;b'");
});

test('the instruction names the exact command, to run in the background without waiting for it, and ends the turn', () => {
  const command = receiverCommand({ pluginRoot: '/p', member: 'run/critic', conversationId: 'c1' });
  const instruction = stopInstruction(command);
  assert.ok(instruction.includes(command), instruction);
  assert.match(instruction, /run_command/);
  assert.match(instruction, /background/);
  assert.match(instruction, /do not wait/i);
  assert.match(instruction, /end your turn/i);
});
