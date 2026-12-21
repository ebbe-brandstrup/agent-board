import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { agyPluginPath, commandPath } from './support/places/commands.mjs';
import { agySessionsForEachTest } from './support/places/harness/agy-sessions.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { runProcess } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { frameShown } from './support/values/frames.mjs';
import { harnessEvent } from './support/values/harness-events.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';

/*
 * The door file of `board-agy-hook`, the agy plugin's hook command. Its cases run on the local board:
 * they prove the command's translation of each event agy sends it, which is the same on every board,
 * while what differs between boards, the port operations the hooks call (whether the member is
 * present, its armed receiver, a message's read), is the board port suite's. The cases on a stand-in
 * agy session run on the local board for the same reason.
 */

const { builder, critic } = MEMBERS;
const scratch = scratchFolders('board-agy-hook-command-');
const PLUGIN = agyPluginPath();
const PLUGIN_HOOKS = JSON.parse(readFileSync(path.join(PLUGIN, 'hooks.json'), 'utf8'))['agent-board'];
const CONVERSATION = 'conversation-a';
/** The receiver command the plugin has the agent run for the critic in `CONVERSATION`, written out by hand. */
const RECEIVER_COMMAND = `node ${path.join(PLUGIN, 'board-receive.mjs')} --as ${critic} --harness agy --session ${CONVERSATION}`;

/** A message as agy shows its model a background command's output, every line end written `\r\n`, on the local board. */
const shownByAgy = (posted, text) => frameShown(posted, { from: builder, text, verifiedBy: 'grants-alone', lineEnd: '\r\n' });

/** The step agy injects into the transcript when a background command ends, holding what it printed. */
const finishedNotice = (output) => `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-10T00:00:00Z sender=${CONVERSATION}/task-1 priority=MESSAGE_PRIORITY_HIGH content=Task id "${CONVERSATION}/task-1" finished with result:\nDuration: 1s\nCommand exited with code 0.\n\nCommand output:\n${output}\nLog: file:///tasks/task-1.log\n</SYSTEM_MESSAGE>`;

/** A transcript in agy's step shape, one JSON object per line. */
const transcriptOf = (steps) => steps.map(([type, fields], index) => `${JSON.stringify({ step_index: index, source: type === 'PLANNER_RESPONSE' ? 'MODEL' : 'SYSTEM', type, status: 'DONE', created_at: '2026-12-10T00:00:00Z', ...fields })}\n`).join('');

/** Runs the plugin's hook for `name` as agy runs it: its command from `hooks.json`, through `sh -c` in the plugin's folder with `PLUGIN_ROOT` set, the event on standard input. */
function runPluginHook(name, input, env) {
  const [{ command }] = (PLUGIN_HOOKS[name] ?? []).flatMap((entry) => entry.hooks ?? [entry]);
  return runProcess('/bin/sh', ['-c', command], { env: { ...env, PLUGIN_ROOT: PLUGIN }, stdin: input, cwd: PLUGIN });
}

/** Runs `board-agy-hook` with `args` and an event on standard input, as a session with no board configured but what `env` gives. */
function runHook(args, env = {}) {
  const { BOARD_MEMBER, BOARD_CONFIG, ...rest } = process.env;
  const event = JSON.stringify({ conversationId: 'c', rootConversationId: 'c', transcriptPath: '/nowhere', hookEventName: 'x' });
  return runProcess(process.execPath, [commandPath('board-agy-hook'), ...args], { env: { ...rest, ...env }, stdin: event });
}

test('with no member named, each hook as a process answers its nothing, with no board opened', async () => {
  const answers = await Promise.all(['post-invocation', 'stop', 'pre-tool-use'].map(async (name) => (await runHook([name])).stdout));
  assert.deepEqual(answers, ['{}', '{}', '']);
});

test('an unknown hook name exits 1 with the reason on standard error and nothing on standard output', async () => {
  const { status, stdout, stderr } = await runHook(['no-such-hook']);
  assert.deepEqual([status, stdout, stderr === ''], [1, '', false]);
});

test('a board that cannot be reached leaves a hook answering its nothing, with the reason on standard error', async () => {
  const { stdout, stderr } = await runHook(['stop'], { BOARD_MEMBER: critic, PLUGIN_ROOT: '/plugin', BOARD_CONFIG: '/nowhere/config.json' });
  assert.deepEqual([stdout, stderr.startsWith('board-agy-hook stop:')], ['{}', true]);
});

test("fed agy's PreToolUse for the receiver command its Stop names, the plugin's hook allows it", async () => {
  const toolCall = { name: 'run_command', args: { CommandLine: RECEIVER_COMMAND } };
  const { status, stdout } = await runPluginHook('PreToolUse', harnessEvent('agy', 'PreToolUse', { conversationId: CONVERSATION, rootConversationId: CONVERSATION, toolCall }), { ...process.env, BOARD_MEMBER: critic });
  assert.deepEqual([status, stdout], [0, JSON.stringify({ decision: 'allow' })]);
});

describe("the agy plugin's hooks on a local board", () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());
  const env = () => ({ ...board.envOf(critic), BOARD_MEMBER: critic });
  const conversationFiles = async (steps) => {
    const folder = await scratch();
    const transcriptPath = path.join(folder, 'transcript.jsonl');
    await writeFile(transcriptPath, transcriptOf(steps));
    return { transcriptPath, artifactDirectoryPath: path.join(folder, 'artifacts') };
  };

  test("fed agy's Stop where the member is not present, the plugin's hook sends the agent back to run the receiver command, and records that it did in the conversation's folder", async () => {
    const files = await conversationFiles([['USER_INPUT', { content: 'begin' }]]);
    const { status, stdout } = await runPluginHook('Stop', harnessEvent('agy', 'Stop', { conversationId: CONVERSATION, rootConversationId: CONVERSATION, ...files }), env());
    const answer = JSON.parse(stdout);
    assert.deepEqual([status, answer.decision, answer.reason.split('\n\n')[1]], [0, 'continue', RECEIVER_COMMAND]);
    assert.deepEqual(JSON.parse(await readFile(path.join(files.artifactDirectoryPath, 'scratch', 'agent-board-send-back.json'), 'utf8')), { armed: null, prompts: 1 });
  });

  test("A26 fed agy's PreInvocation, the plugin's hook records the turn's start, so its member reads working, and answers {}", async () => {
    const { status, stdout } = await runPluginHook('PreInvocation', harnessEvent('agy', 'PreInvocation', { conversationId: CONVERSATION, rootConversationId: CONVERSATION }), env());
    assert.deepEqual([status, stdout, (await board.run(['state', critic])).value.state], [0, '{}', 'working']);
  });

  test("A4 fed agy's PostInvocation for a model call shown a message in the transcript, the plugin's hook marks it read and answers {}", async () => {
    const { value: posted } = await board.run(['post', '--from', builder, '--to', critic, 'your turn']);
    const files = await conversationFiles([
      ['USER_INPUT', { content: 'begin' }],
      ['PLANNER_RESPONSE', { content: 'ok' }],
      ['SYSTEM_MESSAGE', { content: finishedNotice(shownByAgy(posted, 'your turn')) }],
      ['PLANNER_RESPONSE', { content: 'ok' }],
    ]);
    const { status, stdout } = await runPluginHook('PostInvocation', harnessEvent('agy', 'PostInvocation', { conversationId: CONVERSATION, rootConversationId: CONVERSATION, initialNumSteps: 2, ...files }), env());
    assert.deepEqual([status, stdout], [0, '{}']);
    assert.equal(typeof (await board.run(['facts', posted.id, '--as', critic])).value.read, 'string');
  });
});

/**
 * These cases run the plugin in a stand-in agy session, which models what agy was observed to do.
 * They prove the plugin against that model alone, and go once the harness suite runs real agy
 * sessions (TECH_DEBT.md).
 */
describe('A17 an agy session is sent back to start a receiver exactly where none runs, as the stand-in agy session shows', () => {
  const { board, sessions, signal } = agySessionsForEachTest({ beforeEach, afterEach }, newLocalBoard);
  const post = async (text) => (await board().run(['post', '--from', builder, '--to', critic, text])).value;
  const present = () => board().present(critic);
  const stopsOf = async (session) => (await session.events()).filter(({ event }) => event === 'Stop');
  const sentBack = async (session) => (await session.events()).filter(({ event }) => event === 'sent-back');
  /**
   * The `Stop` whose answer sent the session back to start its receiver number `nth`, counted from 0,
   * found by the order the session recorded its events: the receiver's start follows the send-back
   * that asked for it, which follows that `Stop`. A wake can reach the session while a `Stop` runs,
   * so which `Stop` follows the wake depends on timing, and the order of these three does not.
   */
  const stopThatStarted = async (session, nth) => {
    const events = await session.events();
    const started = events.map(({ event }, at) => (event === 'receiver-started' ? at : -1)).filter((at) => at !== -1)[nth];
    const sentBack = events.findLastIndex(({ event }, at) => event === 'sent-back' && at < started);
    return events.findLast(({ event }, at) => event === 'Stop' && at < sentBack);
  };

  test('after a wake, with another background command running, the session is sent back to start a receiver, which hands it the next message', async () => {
    const session = sessions().start(critic, { background: true });
    await session.event('allowed');
    const first = await post('one');
    assert.ok((await session.event('receiver-ended', 0)).stdout.includes(`Message ${first.id} `));
    await session.event('receiver-started', 1);
    const next = await post('two');
    const woken = await session.event('receiver-ended', 1);
    assert.deepEqual([woken.status, woken.stdout.includes(`Message ${next.id} `)], [0, true]);
    const sentBackAfterTheWake = await stopThatStarted(session, 1);
    assert.equal(sentBackAfterTheWake.fields.fullyIdle, false, 'the setup holds: the other background command was running when the session was sent back after the wake');
  });

  test('two sessions given one member keep one receiver between them, and neither takes it from the other', async () => {
    const first = sessions().start(critic, { id: 'conversation-a' });
    await first.event('allowed');
    await eventually(signal(), present, (is) => is === true, 'the first session\'s receiver makes the member present');
    const second = sessions().start(critic, { id: 'conversation-b' });
    await second.event('turn-ended');
    assert.deepEqual([(await stopsOf(second)).map(({ stdout }) => stdout), await sentBack(second)], [['{}'], []]);
    const posted = await post('for the one receiver');
    assert.ok((await first.event('receiver-ended')).stdout.includes(`Message ${posted.id} `));
    assert.equal((await second.events()).some(({ event }) => event === 'receiver-started'), false);
    await first.event('receiver-started', 1);
    assert.ok((await sentBack(first)).length >= 2, 'the first session is sent back again once its receiver has handed over');
    assert.equal((await sentBack(second)).length, 0);
  });
});
