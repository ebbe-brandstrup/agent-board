#!/usr/bin/env node
/**
 * A stand-in for an agy session with the agent-board plugin, doing what agy was observed to do
 * (`.journals/2026-12-10-163946-agy-harness.md`, "T1: what agy does, measured"). It keeps a
 * transcript in agy's step shape, one JSON object per line, and runs the plugin's hook commands from
 * the plugin's own `hooks.json`, through `sh -c` in the plugin's folder with `PLUGIN_ROOT` set, each
 * with agy's event on standard input.
 *
 * A turn is a model call, which runs `PreInvocation`, appends a `PLANNER_RESPONSE` step and runs
 * `PostInvocation`, and then `Stop`. A `Stop` answer that continues injects its reason as a system message, and the stand-in,
 * as the model, runs the command that message names as a background command: it runs `PreToolUse`
 * for it first, starts it as its child where the answer allows it, and runs `Stop` again, with
 * `executionNum` counting the times the turn was sent back and `continuationActive` true. A background command that ends is injected, with
 * every line end written `\r\n` inside a notice shaped as agy's is, before the session's next model
 * call, which a turn of its own makes where the session is idle. On SIGTERM it sends SIGHUP to the commands it started, as agy does
 * when it ends, and exits once they have.
 *
 * It records each thing it does in its events file: each hook's run as an event named for it
 * (`PreInvocation`, `PostInvocation`, `Stop`, `PreToolUse`) with the `fields` of its event beside the common ones, and
 * its `stdout` and `stderr`, `injected` with each step it injected, `sent-back` with the reason,
 * `allowed` or `not-allowed` with the command, `receiver-started` and `receiver-ended` for the
 * receiver, and `turn-ended` with whether the member was sent back in it.
 *
 * Usage: stand-in-agy.mjs <events file> <plugin folder>, with `BOARD_MEMBER` in its environment
 * as the plugin reads it. `STAND_IN_SESSION_ID` is the conversation's id, `stand-in-agy-<pid>` by
 * default. With `STAND_IN_BACKGROUND=1` it starts another background command, which runs until the
 * session ends, in its first turn. Whatever waits to be injected before a `Stop` is taken by a model
 * call first, and a turn sends the agent back at most `FORCED_CONTINUATIONS` times, as agy caps it.
 * The conversation's events name a folder of its own beside the events file as
 * `artifactDirectoryPath`.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { standIn } from './hook.mjs';

const [events, pluginRoot] = process.argv.slice(2);
const { record, hook } = standIn(events);
const CONVERSATION = process.env.STAND_IN_SESSION_ID ?? `stand-in-agy-${process.pid}`;
const TRANSCRIPT = `${events}.transcript.jsonl`;
const ARTIFACTS = `${events}.artifacts/${CONVERSATION}`;
const PLUGIN_HOOKS = JSON.parse(readFileSync(path.join(pluginRoot, 'hooks.json'), 'utf8'))['agent-board'];
const AT = '2026-12-10T00:00:00Z';
const NOTICE_HEAD = 'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.';

const asAgyWritesIt = (text) => text.replaceAll('\n', '\r\n');
const answerOf = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

let steps = 0;
const append = (source, type, fields) => appendFileSync(TRANSCRIPT, `${JSON.stringify({ step_index: steps++, source, type, status: 'DONE', created_at: AT, ...fields })}\n`);

/** The hook commands of an event, `PreToolUse`'s grouped under the matcher the tool's name meets. */
const handlersOf = (name, tool) => (PLUGIN_HOOKS[name] ?? []).flatMap((entry) => (entry.hooks === undefined ? [entry] : entry.matcher === tool ? entry.hooks : []));

/** Runs the plugin's hooks for an event of the conversation; resolves to the answer of the first one that runs. */
async function runHooks(name, fields) {
  const input = JSON.stringify({ conversationId: CONVERSATION, rootConversationId: CONVERSATION, transcriptPath: TRANSCRIPT, artifactDirectoryPath: ARTIFACTS, hookEventName: name, ...fields });
  const answers = [];
  for (const { command } of handlersOf(name, fields.toolCall?.name)) {
    const { status, stdout, stderr } = await hook(command, input, { cwd: pluginRoot, env: { PLUGIN_ROOT: pluginRoot }, started: null }).ended;
    record({ event: name, fields, status, stdout, stderr });
    answers.push({ status, stdout, stderr });
  }
  return answers[0] ?? { status: 0, stdout: '', stderr: '' };
}

const running = new Set();
const notices = [];
let wake;
let tasks = 0;

const systemMessage = (content) => ({ source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content });
const noticeOf = (sender, content) => systemMessage(`${NOTICE_HEAD}\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=${AT} sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${content}\n</SYSTEM_MESSAGE>`);
const finishedNotice = (task, { status, stdout, stderr }) => noticeOf(`${CONVERSATION}/task-${task}`, `Task id "${CONVERSATION}/task-${task}" finished with result:\nDuration: 1s\nCommand exited with code ${status}.\n\nCommand output:\n${asAgyWritesIt(stdout + stderr)}\nLog: file:///tasks/task-${task}.log`);

function inject(step) {
  notices.push(step);
  wake?.();
}

/** Starts a command as a background command of the session, injecting what it printed once it ends. */
function startBackground(command, { receiver }) {
  tasks += 1;
  const task = tasks;
  const started = hook(command, '', { started: receiver ? 'receiver-started' : 'background-started' });
  running.add(started);
  append('MODEL', 'GENERIC', { status: 'RUNNING', content: `Tool is running as a background task with task id: ${CONVERSATION}/task-${task}\nTask Description: ${command}` });
  started.ended.then((ended) => {
    running.delete(started);
    if (receiver) record({ event: 'receiver-ended', ...ended });
    inject(finishedNotice(task, ended));
  });
}

/** One model call: runs `PreInvocation`, injects what is waiting for the model, then appends its response and runs `PostInvocation`. */
async function modelCall(toolCalls) {
  const initialNumSteps = steps;
  await runHooks('PreInvocation', { initialNumSteps });
  for (const { source, type, content } of notices.splice(0)) {
    append(source, type, { content });
    record({ event: 'injected', content });
  }
  append('MODEL', 'PLANNER_RESPONSE', { model: 'stand-in', ...(toolCalls === undefined ? { content: 'ok' } : { tool_calls: toolCalls }) });
  record({ event: 'model-call', initialNumSteps });
  await runHooks('PostInvocation', { initialNumSteps });
}

/** What the model does with the instruction a `Stop` answer gave it: the command on the line of its own, run in the background where `PreToolUse` allows it. */
async function startTheReceiver(reason) {
  const command = reason.split('\n\n')[1];
  await modelCall([{ name: 'run_command', args: { CommandLine: command, WaitMsBeforeAsync: 500 } }]);
  const { stdout } = await runHooks('PreToolUse', { toolCall: { name: 'run_command', args: { CommandLine: command } } });
  if (answerOf(stdout)?.decision !== 'allow') {
    record({ event: 'not-allowed', command });
    return;
  }
  record({ event: 'allowed', command });
  startBackground(command, { receiver: true });
}

/** The most times agy lets `Stop` hooks send the agent back in one turn (measured: the eleventh `Stop` of a turn ends it). */
const FORCED_CONTINUATIONS = 10;

async function turn() {
  await modelCall();
  let sentBack = false;
  for (let executionNum = 0; ; executionNum += 1) {
    while (notices.length > 0) await modelCall();
    const { stdout } = await runHooks('Stop', { executionNum, continuationActive: executionNum > 0, fullyIdle: running.size === 0 });
    const answer = answerOf(stdout);
    if (answer?.decision !== 'continue' || executionNum === FORCED_CONTINUATIONS) break;
    sentBack = true;
    record({ event: 'sent-back', reason: answer.reason });
    inject(noticeOf(`${CONVERSATION}/stop-hook`, answer.reason));
    await startTheReceiver(answer.reason);
    await modelCall();
  }
  record({ event: 'turn-ended', sentBack });
}

append('USER_EXPLICIT', 'USER_INPUT', { content: '<USER_REQUEST>\nbegin\n</USER_REQUEST>' });
if (process.env.STAND_IN_BACKGROUND === '1') startBackground('exec sleep 3600', { receiver: false });
setInterval(() => {}, 60_000);
process.once('SIGTERM', async () => {
  for (const { child } of running) child.kill('SIGHUP');
  await Promise.all([...running].map(({ ended }) => ended));
  process.exit(0);
});

for (;;) {
  await turn();
  if (notices.length === 0) await new Promise((resolve) => { wake = resolve; });
  wake = undefined;
}
