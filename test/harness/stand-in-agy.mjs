#!/usr/bin/env node
/**
 * A stand-in for an agy session with the agent-board plugin, doing what agy was observed to do
 * (the journal's "T1: what agy does, measured"). It keeps a transcript in agy's step shape, one JSON
 * object per line, and runs the plugin's hook commands from the plugin's own `hooks.json`, through
 * `sh -c` in the plugin's folder with `PLUGIN_ROOT` set, each with agy's event on standard input.
 *
 * A turn is a model call, which appends a `PLANNER_RESPONSE` step and runs `PostInvocation`, and then
 * `Stop`. A `Stop` answer that continues injects its reason as a system message, and the stand-in,
 * as the model, runs the command that message names as a background command: it runs `PreToolUse`
 * for it first, starts it as its child where the answer allows it, and runs `Stop` again, with
 * `executionNum` counting the times the turn was sent back and `continuationActive` true. A background command that ends is injected, with
 * every line end written `\r\n` inside a notice shaped as agy's is, before the session's next model
 * call, which a turn of its own makes where the session is idle. On SIGUSR1 it takes a prompt typed
 * by hand, which starts a turn. On SIGTERM it sends SIGHUP to the commands it started, as agy does
 * when it ends, and exits once they have.
 *
 * It records each thing it does in its events file: each hook's run as an event named for it
 * (`PostInvocation`, `Stop`, `PreToolUse`) with the `fields` of its event beside the common ones, and
 * its `stdout` and `stderr`, `injected` with each step it injected, `sent-back` with the reason,
 * `allowed` or `not-allowed` with the command, `receiver-started` and `receiver-ended` for the
 * receiver, its ending with the `task` id its finished notice names, and `turn-ended` with whether
 * the member was sent back in it.
 *
 * Usage: stand-in-agy.mjs <events file> <plugin folder>, with `BOARD_MEMBER` in its environment
 * as the plugin reads it. `STAND_IN_SESSION_ID` is the conversation's id, `stand-in-agy-<pid>` by
 * default. With `STAND_IN_BACKGROUND=1` it starts another background command, which runs until the
 * session ends, in its first turn; with `STAND_IN_SUBAGENT=1` each hook it runs for the session it
 * runs for a subagent's conversation first, recording its answer as `subagent-<hook>`; with
 * `STAND_IN_DECLINE=1` it does not run the command a `Stop` answer names, as an agent that failed to;
 * with `STAND_IN_RECEIVER_FAILS=1` it runs that command with a `BOARD_CONFIG` naming no file, so it ends before it arms;
 * with `STAND_IN_WAKE_JOINS_TURN=1`, once a `Stop` answer has sent the agent back, it holds the turn open
 * until a background command ends, so the wake joins that turn, as agy does with a wake that lands
 * before the turn's end. Whatever waits to be injected before a `Stop` is taken by a model call first,
 * and a turn sends the agent back at most `FORCED_CONTINUATIONS` times, as agy caps it, or without end
 * with `STAND_IN_NO_CAP=1`, as a harness that does not. Each conversation's events name a folder of
 * its own beside the events file as `artifactDirectoryPath`.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { standIn } from './hook.mjs';

const [events, pluginRoot] = process.argv.slice(2);
const { record, hook } = standIn(events);
const CONVERSATION = process.env.STAND_IN_SESSION_ID ?? `stand-in-agy-${process.pid}`;
const SUBAGENT = `${CONVERSATION}-subagent`;
const TRANSCRIPT = `${events}.transcript.jsonl`;
const artifactsOf = (conversationId) => `${events}.artifacts/${conversationId}`;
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

/** Runs the plugin's hooks for an event of a conversation; resolves to the answer of the first one that runs. */
async function runHooks(name, fields, { conversationId = CONVERSATION, as = name } = {}) {
  const input = JSON.stringify({ conversationId, rootConversationId: CONVERSATION, transcriptPath: TRANSCRIPT, artifactDirectoryPath: artifactsOf(conversationId), hookEventName: name, ...fields });
  const answers = [];
  for (const { command } of handlersOf(name, fields.toolCall?.name)) {
    const { status, stdout, stderr } = await hook(command, input, { cwd: pluginRoot, env: { PLUGIN_ROOT: pluginRoot }, started: null }).ended;
    record({ event: as, fields, status, stdout, stderr });
    answers.push({ status, stdout, stderr });
  }
  return answers[0] ?? { status: 0, stdout: '', stderr: '' };
}

/** Runs a hook as the session's and, where there is a subagent, as its conversation's first. */
async function runHooksForSession(name, fields) {
  if (process.env.STAND_IN_SUBAGENT === '1') await runHooks(name, fields, { conversationId: SUBAGENT, as: `subagent-${name}` });
  return runHooks(name, fields);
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
  const env = receiver && process.env.STAND_IN_RECEIVER_FAILS === '1' ? { BOARD_CONFIG: `${events}.no-such-config.json` } : {};
  const started = hook(command, '', { env, started: receiver ? 'receiver-started' : 'background-started' });
  running.add(started);
  append('MODEL', 'GENERIC', { status: 'RUNNING', content: `Tool is running as a background task with task id: ${CONVERSATION}/task-${task}\nTask Description: ${command}` });
  started.ended.then((ended) => {
    running.delete(started);
    if (receiver) record({ event: 'receiver-ended', task: `${CONVERSATION}/task-${task}`, ...ended });
    inject(finishedNotice(task, ended));
  });
}

/** One model call: injects what is waiting for the model, then appends its response and runs `PostInvocation`. */
async function modelCall(toolCalls) {
  const initialNumSteps = steps;
  for (const { source, type, content } of notices.splice(0)) {
    append(source, type, { content });
    record({ event: 'injected', content });
  }
  append('MODEL', 'PLANNER_RESPONSE', { model: 'stand-in', ...(toolCalls === undefined ? { content: 'ok' } : { tool_calls: toolCalls }) });
  record({ event: 'model-call', initialNumSteps });
  await runHooksForSession('PostInvocation', { initialNumSteps });
}

/** What the model does with the instruction a `Stop` answer gave it: the command on the line of its own, run in the background where `PreToolUse` allows it. */
async function startTheReceiver(reason) {
  const command = reason.split('\n\n')[1];
  if (process.env.STAND_IN_DECLINE === '1') return;
  await modelCall([{ name: 'run_command', args: { CommandLine: command, WaitMsBeforeAsync: 500 } }]);
  const { stdout } = await runHooksForSession('PreToolUse', { toolCall: { name: 'run_command', args: { CommandLine: command } } });
  if (answerOf(stdout)?.decision !== 'allow') {
    record({ event: 'not-allowed', command });
    return;
  }
  record({ event: 'allowed', command });
  startBackground(command, { receiver: true });
}

/** The most times agy lets `Stop` hooks send the agent back in one turn (measured: the eleventh `Stop` of a turn ends it), or no most with `STAND_IN_NO_CAP=1`. */
const FORCED_CONTINUATIONS = process.env.STAND_IN_NO_CAP === '1' ? Infinity : 10;

/** Waits, where the session holds its turn open for a wake, until something waits to be injected. */
async function wakeJoiningTheTurn(executionNum) {
  if (process.env.STAND_IN_WAKE_JOINS_TURN !== '1' || executionNum === 0 || notices.length > 0) return;
  await new Promise((resolve) => { wake = resolve; });
  wake = undefined;
}

async function turn() {
  await modelCall();
  let sentBack = false;
  for (let executionNum = 0; ; executionNum += 1) {
    await wakeJoiningTheTurn(executionNum);
    while (notices.length > 0) await modelCall();
    const { stdout } = await runHooksForSession('Stop', { executionNum, continuationActive: executionNum > 0, fullyIdle: running.size === 0 });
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
process.on('SIGUSR1', () => inject({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\na prompt typed by hand\n</USER_REQUEST>' }));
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
