import { MemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { jsonObjectOrUndefined } from '../receiver/json-object.mjs';
import { harnessRow } from '../receiver/harness-rows.mjs';
import { readFromPrompt } from '../receiver/read-door.mjs';
import { receiverCommand, stopInstruction } from './receiver-command.mjs';
import { stopDecision } from './stop.mjs';

const ALLOW = JSON.stringify({ decision: 'allow' });

/**
 * Each hook agy runs, by the name `board-agy-hook` is given: what it prints where it has nothing to
 * say, and how it answers an event of its session's member. agy reads a hook's standard output
 * strictly, as the one result shape of its event and nothing else, and reads `{}` from a
 * `PreToolUse` hook as a denial of the command, so that hook's nothing is no output at all.
 */
const HOOKS = {
  'post-invocation': { nothing: '{}', answer: markFramedMessagesRead },
  stop: { nothing: '{}', answer: sendBackToStartReceiver },
  'pre-tool-use': { nothing: '', answer: allowTheReceiverCommand },
};

/**
 * Answers one event of an agy hook, as the member the environment names, for the plugin's door
 * `board-agy-hook`. Whatever the board answers, what it prints is valid for the event: a failure,
 * of the board or of the event's shape, is reported in `stderr`, which agy logs, and the hook
 * answers its nothing, so agy goes on as it would without the plugin. A session with no
 * `BOARD_MEMBER` is not on the board, and a hook in a subagent's conversation is not the session's:
 * each answers its nothing and opens no board.
 *
 * @param {string} name `post-invocation`, `stop` or `pre-tool-use`
 * @param {object} input
 * @param {Record<string, string | undefined>} input.env the session's environment: `BOARD_MEMBER`,
 *   and `PLUGIN_ROOT`, the plugin's folder, which agy sets for its hooks
 * @param {string} input.input the event, a JSON object on standard input
 * @param {{ port: () => Promise<object>, readFile: (path: string) => Promise<string> }} input.io the board's port, opened where a hook needs it, and the transcript's file
 * @returns {Promise<{ stdout: string, stderr: string }>}
 * @throws {BoardRefusal} `bad-invocation` for a name that is no hook of the plugin
 */
export async function agyHook(name, { env, input, io }) {
  if (!Object.hasOwn(HOOKS, name)) throw new BoardRefusal('bad-invocation', `there is no hook ${JSON.stringify(name)}; the hooks are ${Object.keys(HOOKS).join(', ')}`);
  const { nothing, answer } = HOOKS[name];
  if (!env.BOARD_MEMBER) return { stdout: nothing, stderr: '' };
  try {
    const event = eventOf(input);
    if (event.conversationId !== event.rootConversationId) return { stdout: nothing, stderr: '' };
    return { stdout: await answer({ event, input, member: MemberId.parse(env.BOARD_MEMBER), pluginRoot: env.PLUGIN_ROOT, io }), stderr: '' };
  } catch (error) {
    return { stdout: nothing, stderr: `board-agy-hook ${name}: ${error.message}\n` };
  }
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
  await readFromPrompt({ port: await io.port(), member, harness: harnessRow('agy'), input, readFile: io.readFile });
  return HOOKS['post-invocation'].nothing;
}

async function sendBackToStartReceiver({ event, member, pluginRoot, io }) {
  const present = await (await io.port()).present(member);
  if (stopDecision({ continuationActive: event.continuationActive === true }, present) === 'nothing') return HOOKS.stop.nothing;
  const command = receiverCommand({ pluginRoot: requirePluginRoot(pluginRoot), member: member.toString(), conversationId: event.conversationId });
  return JSON.stringify({ decision: 'continue', reason: stopInstruction(command) });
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
