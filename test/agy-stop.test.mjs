import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { receiverCommand, stopInstruction } from '../src/agy/receiver-command.mjs';
import { stopDecision } from '../src/agy/stop.mjs';

test('Stop starts a receiver exactly where the member is not present, whether the agent was already sent back in the turn or is idle', () => {
  for (const continuationActive of [false, true]) {
    for (const fullyIdle of [true, false]) {
      const event = { continuationActive, fullyIdle };
      assert.equal(stopDecision(event, false), 'start', JSON.stringify(event));
      assert.equal(stopDecision(event, true), 'nothing', JSON.stringify(event));
    }
  }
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
