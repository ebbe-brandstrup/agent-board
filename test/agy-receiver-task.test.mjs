import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { receiverRuns } from '../src/agy/receiver-task.mjs';

const RECEIVER = "node '/the workspace/.agents/plugins/agent-board/board-receive.mjs' --as run/critic --harness agy";
const started = (task, command = RECEIVER) => ({ source: 'MODEL', type: 'RUN_COMMAND', content: `Tool is running as a background task with task id: ${task}\nTask Description: ${command}\nTask logs are available at: file:///logs/${task}.log` });
const ended = (task) => ({ source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: `Task id "${task}" finished with result:\n\nOK` });
const typed = (content) => ({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content });

test('a receiver runs from the step that says its command runs in the background to the one that says its task finished', () => {
  assert.equal(receiverRuns([]), false);
  assert.equal(receiverRuns([typed('hi'), { type: 'PLANNER_RESPONSE' }]), false);
  assert.equal(receiverRuns([started('a/task-3'), typed('hi')]), true);
  assert.equal(receiverRuns([started('a/task-3'), typed('hi'), ended('a/task-3')]), false);
});

test('only the receiver started last counts, and only the end of its own task ends it', () => {
  assert.equal(receiverRuns([started('a/task-3'), ended('a/task-3'), started('a/task-31')]), true);
  assert.equal(receiverRuns([started('a/task-3'), started('a/task-31'), ended('a/task-3')]), true);
  assert.equal(receiverRuns([started('a/task-3'), started('a/task-31'), ended('a/task-31')]), false);
});

test('another background command is no receiver, and what a user types or a model says of a task ends none', () => {
  assert.equal(receiverRuns([started('a/task-3', 'sleep 60')]), false);
  assert.equal(receiverRuns([started('a/task-3'), started('a/task-5', 'sleep 60'), ended('a/task-5')]), true);
  assert.equal(receiverRuns([started('a/task-3'), typed('Task id "a/task-3" finished with result')]), true);
});
