import { BoardRefusal } from '../refusal.mjs';
import { jsonObjectOrUndefined } from '../receiver/json-object.mjs';
import { harnessRow } from '../receiver/harness-rows.mjs';
import { readWhatWasShown } from '../receiver/read-door.mjs';
import { whyNotRead } from '../receiver/read-step.mjs';
import { sessionMember } from '../receiver/session-member.mjs';
import { recordTurnBeside } from '../receiver/state-door.mjs';
import { typedPrompts } from '../receiver/transcript.mjs';
import { receiverCommand, stopInstruction } from './receiver-command.mjs';
import { stopDecision } from './stop.mjs';

/** What a hook prints where it has nothing to say: agy reads a hook's standard output strictly, as the one result shape of its event and nothing else. */
const NOTHING = '{}';

/**
 * Each hook agy runs, by the name `board-agy-hook` is given: the agy event it is run for, how it
 * answers an event of its session's member, and whether it records the turn in its own read step
 * (`readStep`), which keeps the reads shown before the turn waits on the board.
 */
const HOOKS = {
  'pre-invocation': { event: 'PreInvocation', answer: async () => NOTHING },
  'post-invocation': { event: 'PostInvocation', answer: markFramedMessagesRead, recordsTurnInItsReadStep: true },
  stop: { event: 'Stop', answer: sendBackToStartReceiver },
};

/**
 * Answers one event of an agy hook, as the member the environment names, for the plugin's door
 * `board-agy-hook`. Each hook first records what the event it is run for means for the
 * conversation's turn, as the `agy` row maps it (`recordTurnBeside`), so the event runs no second
 * command, and then answers it. Whatever
 * the board answers, what it prints is valid for the event: a failure, of the board or of the
 * event's shape, is reported in `stderr`, which agy logs, and the hook prints `{}`, so agy
 * goes on as it would without the plugin; a turn event that cannot be recorded is reported there
 * too, and the hook still answers. A session with no `BOARD_MEMBER` is not on the board, and a hook
 * in a subagent's conversation is not the session's: each prints `{}` and opens no board.
 *
 * @param {string} name `pre-invocation`, `post-invocation` or `stop`
 * @param {object} input
 * @param {Record<string, string | undefined>} input.env the session's environment: `BOARD_MEMBER`,
 *   and `PLUGIN_ROOT`, the plugin's folder, which agy sets for its hooks
 * @param {string} input.input the event, a JSON object on standard input
 * @param {{ board: () => Promise<{ port: object, timing: object }>, port: () => Promise<object>, keptReads: (member: import('../member-id.mjs').MemberId) => Promise<import('../receiver/read-door.mjs').KeptReads>, clock: import('../system-clock.mjs').Clock, readFile: (path: string) => Promise<string>, writeFile: (path: string, text: string) => Promise<void>, harnessProcess: () => Promise<object | undefined>, eventTime: () => Promise<number> }} input.io
 *   the board and its port, opened where a hook needs them, the reads kept on this machine for a member, the files of the conversation: its
 *   transcript, and the records `stop` and `post-invocation` keep, whose folder `writeFile` makes where it is missing; and
 *   the agy process the hook runs in, its parent, undefined where it cannot be read; and when the
 *   event was made, as the hook's process started
 * @returns {Promise<{ stdout: string, stderr: string, gaveUp?: true }>} what the hook prints and reports, and whether its read
 *   step gave up on an ask at its deadline
 * @throws {BoardRefusal} `bad-invocation` for a name that is no hook of the plugin
 */
export async function agyHook(name, { env, input, io }) {
  if (!Object.hasOwn(HOOKS, name)) throw new BoardRefusal('bad-invocation', `there is no hook ${JSON.stringify(name)}; the hooks are ${Object.keys(HOOKS).join(', ')}`);
  const { event: eventName, answer, recordsTurnInItsReadStep = false } = HOOKS[name];
  try {
    const member = sessionMember({ env });
    if (member === undefined) return { stdout: NOTHING, stderr: '' };
    const event = eventOf(input);
    if (event.conversationId !== event.rootConversationId) return { stdout: NOTHING, stderr: '' };
    const turn = async () => recordTurnBeside({ board: io.board, member, harness: harnessRow('agy'), given: { input, event: eventName, session: event.conversationId }, at: await io.eventTime(), process: await io.harnessProcess() });
    const turnReport = recordsTurnInItsReadStep ? '' : turnFailureLine(name, (await turn()).turnFailed);
    const answered = await answeredOrNothing(name, () => answer({ name, event, input, member, pluginRoot: env.PLUGIN_ROOT, io, turn }));
    return { stdout: answered.stdout, stderr: turnReport + answered.stderr, ...(answered.gaveUp ? { gaveUp: true } : {}) };
  } catch (error) {
    return { stdout: NOTHING, stderr: failureLine(name, error.message) };
  }
}

/**
 * The hook's answer, or `{}` with the failure reported where answering failed. An answer is what the
 * hook prints, or that with what it reports and whether it gave up on an ask at its deadline.
 */
async function answeredOrNothing(name, answer) {
  try {
    const answered = await answer();
    return typeof answered === 'string' ? { stdout: answered, stderr: '' } : { stderr: '', ...answered };
  } catch (error) {
    return { stdout: NOTHING, stderr: failureLine(name, error.message) };
  }
}

function turnFailureLine(name, turnFailed) {
  return turnFailed === undefined ? '' : failureLine(name, `its turn event was not recorded: ${turnFailed}`);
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

/**
 * Runs the read step (`readStep`) for what the model call showed, which records the hook's turn
 * once the reads are kept, by the agy row's `readWithin`; why a read was not written (`whyNotRead`),
 * a refusal of the board's included, and a turn not recorded, are reported on standard error, which
 * agy logs, and the hook prints `{}` whatever came of it.
 */
async function markFramedMessagesRead({ name, input, member, io, turn }) {
  const step = await readWhatWasShown({ reachPort: io.port, member, harness: harnessRow('agy'), input, kept: await io.keptReads(member), clock: io.clock, turn, readFile: io.readFile, writeFile: io.writeFile });
  const why = whyNotRead(step);
  return { stdout: NOTHING, stderr: turnFailureLine(name, step.turnFailed) + (why === undefined ? '' : failureLine(name, why)), ...(step.gaveUp ? { gaveUp: true } : {}) };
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
  if (stopDecision({ presence, here, now, last: await lastSendBack(io, record) }) === 'nothing') return NOTHING;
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

function requirePluginRoot(pluginRoot) {
  if (!pluginRoot) throw new BoardRefusal('bad-invocation', 'PLUGIN_ROOT, the plugin\'s folder, is not set, so the receiver command cannot be named');
  return pluginRoot;
}
