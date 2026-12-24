import { BoardRefusal } from '../refusal.mjs';
import { jsonObjectOrUndefined } from '../receiver/json-object.mjs';
import { harnessRow } from '../receiver/harness-rows.mjs';
import { readWhatWasShown } from '../receiver/read-door.mjs';
import { sessionMember } from '../receiver/session-member.mjs';
import { recordTurnBeside } from '../receiver/state-door.mjs';
import { typedPrompts } from '../receiver/transcript.mjs';
import { receiverCommand, stopInstruction } from './receiver-command.mjs';
import { stopDecision } from './stop.mjs';

const ALLOW = JSON.stringify({ decision: 'allow' });

/**
 * Each hook agy runs, by the name `board-agy-hook` is given: the agy event it is run for, what it
 * prints where it has nothing to say, and how it answers an event of its session's member. agy
 * reads a hook's standard output strictly, as the one result shape of its event and nothing else,
 * and reads `{}` from a `PreToolUse` hook as a denial of the command, so that hook's nothing is no
 * output at all.
 */
const HOOKS = {
  'pre-invocation': { event: 'PreInvocation', nothing: '{}', answer: async () => '{}' },
  'post-invocation': { event: 'PostInvocation', nothing: '{}', answer: markFramedMessagesRead },
  stop: { event: 'Stop', nothing: '{}', answer: sendBackToStartReceiver },
  'pre-tool-use': { event: 'PreToolUse', nothing: '', answer: allowTheReceiverCommand },
};

/**
 * Answers one event of an agy hook, as the member the environment names, for the plugin's door
 * `board-agy-hook`. Each hook first records what the event it is run for means for the
 * conversation's turn, as the `agy` row maps it (`recordTurnBeside`), so the event runs no second
 * command, and then answers it. Whatever
 * the board answers, what it prints is valid for the event: a failure, of the board or of the
 * event's shape, is reported in `stderr`, which agy logs, and the hook answers its nothing, so agy
 * goes on as it would without the plugin; a turn event that cannot be recorded is reported there
 * too, and the hook still answers. A session with no `BOARD_MEMBER` is not on the board, and a hook
 * in a subagent's conversation is not the session's: each answers its nothing and opens no board.
 *
 * @param {string} name `pre-invocation`, `post-invocation`, `stop` or `pre-tool-use`
 * @param {object} input
 * @param {Record<string, string | undefined>} input.env the session's environment: `BOARD_MEMBER`,
 *   and `PLUGIN_ROOT`, the plugin's folder, which agy sets for its hooks
 * @param {string} input.input the event, a JSON object on standard input
 * @param {{ board: () => Promise<{ port: object, timing: object }>, port: () => Promise<object>, readFile: (path: string) => Promise<string>, writeFile: (path: string, text: string) => Promise<void>, harnessProcess: () => Promise<object | undefined>, eventTime: () => Promise<number> }} input.io
 *   the board and its port, opened where a hook needs them, the files of the conversation: its
 *   transcript, and the records `stop` and `post-invocation` keep, whose folder `writeFile` makes where it is missing; and
 *   the agy process the hook runs in, its parent, undefined where it cannot be read; and when the
 *   event was made, as the hook's process started
 * @returns {Promise<{ stdout: string, stderr: string }>}
 * @throws {BoardRefusal} `bad-invocation` for a name that is no hook of the plugin
 */
export async function agyHook(name, { env, input, io }) {
  if (!Object.hasOwn(HOOKS, name)) throw new BoardRefusal('bad-invocation', `there is no hook ${JSON.stringify(name)}; the hooks are ${Object.keys(HOOKS).join(', ')}`);
  const { event: eventName, nothing, answer } = HOOKS[name];
  try {
    const member = sessionMember({ env });
    if (member === undefined) return { stdout: nothing, stderr: '' };
    const event = eventOf(input);
    if (event.conversationId !== event.rootConversationId) return { stdout: nothing, stderr: '' };
    const { turnFailed } = await recordTurnBeside({ board: io.board, member, harness: harnessRow('agy'), given: { input, event: eventName, session: event.conversationId }, at: await io.eventTime(), process: await io.harnessProcess() });
    const turnReport = turnFailed === undefined ? '' : failureLine(name, `its turn event was not recorded: ${turnFailed}`);
    const answered = await answeredOrNothing(name, () => answer({ event, input, member, pluginRoot: env.PLUGIN_ROOT, io }));
    return { stdout: answered.stdout, stderr: turnReport + answered.stderr };
  } catch (error) {
    return { stdout: nothing, stderr: failureLine(name, error.message) };
  }
}

/** The hook's answer, or its nothing with the failure reported where answering failed. */
async function answeredOrNothing(name, answer) {
  try {
    return { stdout: await answer(), stderr: '' };
  } catch (error) {
    return { stdout: HOOKS[name].nothing, stderr: failureLine(name, error.message) };
  }
}

function failureLine(name, why) {
  return `board-agy-hook ${name}: ${why}\n`;
}

/** @throws {BoardRefusal} `bad-invocation` for an event that is not a JSON object naming its conversation and the session's root conversation */
function eventOf(input) {
  const event = jsonObjectOrUndefined(input);
  if (typeof event?.conversationId !== 'string' || typeof event.rootConversationId !== 'string') {
    throw new BoardRefusal('bad-invocation', 'the event is a JSON object with a conversationId and a rootConversationId');
  }
  return event;
}

async function markFramedMessagesRead({ input, member, io }) {
  await readWhatWasShown({ port: await io.port(), member, harness: harnessRow('agy'), input, readFile: io.readFile, writeFile: io.writeFile });
  return HOOKS['post-invocation'].nothing;
}

/**
 * Sends the agent back to start a receiver as `stopDecision` says, remembering in the conversation's
 * own folder, which agy gives its hooks for their state, what stood when it did. The record is
 * written before the answer, so a send-back it could not record is never made.
 *
 * The armed receiver, presence and the session and harness process they are for are read from one
 * state of the member's own record as its last write left it (`ownPresence`), so a receiver's arming
 * is never read as armed and not yet present, which would send the agent back a second time, and an
 * arming a lagging read has not seen is never missed, which would leave the session without one.
 */
async function sendBackToStartReceiver({ event, member, pluginRoot, io }) {
  const record = sendBackRecordOf(event);
  const port = await io.port();
  const presence = await port.ownPresence(member);
  const here = { conversation: event.conversationId, harness: await io.harnessProcess() };
  const now = { armed: presence.receiver?.toString() ?? null, prompts: typedPrompts(await io.readFile(event.transcriptPath)) };
  if (stopDecision({ presence, here, now, last: await lastSendBack(io, record) }) === 'nothing') return HOOKS.stop.nothing;
  const command = receiverCommand({ pluginRoot: requirePluginRoot(pluginRoot), member: member.toString(), conversationId: event.conversationId });
  await io.writeFile(record, JSON.stringify(now));
  return JSON.stringify({ decision: 'continue', reason: stopInstruction(command) });
}

/** @throws {BoardRefusal} `bad-invocation` for an event without the conversation's own folder */
function sendBackRecordOf({ artifactDirectoryPath }) {
  if (typeof artifactDirectoryPath !== 'string' || artifactDirectoryPath === '') {
    throw new BoardRefusal('bad-invocation', 'the event names no artifactDirectoryPath, the conversation\'s folder where the plugin remembers sending the agent back');
  }
  return `${artifactDirectoryPath}/scratch/agent-board-send-back.json`;
}

/** @returns {Promise<{ armed: string | null, prompts: number } | undefined>} undefined where the conversation never sent the agent back */
async function lastSendBack(io, record) {
  try {
    return JSON.parse(await io.readFile(record));
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function allowTheReceiverCommand({ event, member, pluginRoot }) {
  const { toolCall } = event;
  if (toolCall?.name !== 'run_command') return HOOKS['pre-tool-use'].nothing;
  const command = receiverCommand({ pluginRoot: requirePluginRoot(pluginRoot), member: member.toString(), conversationId: event.conversationId });
  return toolCall.args?.CommandLine === command ? ALLOW : HOOKS['pre-tool-use'].nothing;
}

function requirePluginRoot(pluginRoot) {
  if (!pluginRoot) throw new BoardRefusal('bad-invocation', 'PLUGIN_ROOT, the plugin\'s folder, is not set, so the receiver command cannot be named');
  return pluginRoot;
}
