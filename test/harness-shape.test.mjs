import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { Answer } from '../src/command.mjs';
import { inHarnessShape } from '../src/receiver/commands.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';

const context = { event: 'UserPromptSubmit', text: 'your message id is M1' };
const printed = (how) => inHarnessShape(HARNESS_ROWS.claude, 'board-turn', new Answer({}, how)).stdout;

test("what the session's agent is told is printed as its prompt hook's context, in one object with what its user is told", () => {
  const hookSpecificOutput = { hookEventName: 'UserPromptSubmit', additionalContext: context.text };
  assert.deepEqual(JSON.parse(printed({ context })), { hookSpecificOutput });
  assert.deepEqual(JSON.parse(printed({ context, told: 'a post was refused' })), { systemMessage: 'agent-board: a post was refused', hookSpecificOutput });
  assert.equal(printed({}), '');
});
