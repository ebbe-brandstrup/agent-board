import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { receiverCommand, startInstruction, stopInstruction } from '../src/agy/receiver-command.mjs';

test("A29 the receiver command carries no --session and is identical across conversations", () => {
  const first = receiverCommand({ pluginRoot: '/plugins/agent-board', member: 'run/critic', conversationId: 'conv-1' });
  const second = receiverCommand({ pluginRoot: '/plugins/agent-board', member: 'run/critic', conversationId: 'conv-2' });
  const withoutConversation = receiverCommand({ pluginRoot: '/plugins/agent-board', member: 'run/critic' });
  assert.equal(first, "node '/plugins/agent-board/board-receive.mjs' --as run/critic --harness agy");
  assert.equal(first, second);
  assert.equal(first, withoutConversation);
  assert.ok(!first.includes('--session'), first);
});

test('each part of the receiver command a shell would split or expand is quoted, a quote inside one included', () => {
  const command = receiverCommand({ pluginRoot: "/my plugins/it's $HOME", member: 'run/critic' });
  assert.equal(command, "node '/my plugins/it'\\''s $HOME/board-receive.mjs' --as run/critic --harness agy");
  const unsafeMember = receiverCommand({ pluginRoot: '/plugins/agent-board', member: "run/it's $HOME;a b" });
  assert.equal(unsafeMember, "node '/plugins/agent-board/board-receive.mjs' --as 'run/it'\\''s $HOME;a b' --harness agy");
});

test("each instruction names the exact command, to run in the background after the shortest wait agy gives a command, without waiting for it: a turn's end's then ends the turn, and any other's has the agent go on", () => {
  const command = receiverCommand({ pluginRoot: '/p', member: 'run/critic' });
  const [stop, start] = [stopInstruction(command), startInstruction(command)];
  for (const instruction of [stop, start]) {
    assert.ok(instruction.includes(`\n\n${command}\n\n`), instruction);
    assert.match(instruction, /run_command/);
    assert.match(instruction, /background/);
    assert.match(instruction, /with WaitMsBeforeAsync 500,/);
    assert.match(instruction, /do not wait/i);
  }
  assert.deepEqual([stop, start].map((instruction) => instruction.split('\n').at(-1)), ['Then end your turn.', 'Then go on with what you were doing.']);
});
