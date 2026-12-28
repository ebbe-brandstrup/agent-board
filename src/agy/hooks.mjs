import path from 'node:path';
import { BoardRefusal } from '../refusal.mjs';
import { SessionId } from '../session-id.mjs';
import { jsonObjectOrUndefined } from '../receiver/json-object.mjs';
import { harnessRow, meaningOf } from '../receiver/harness-rows.mjs';
import { hookAnswer } from '../receiver/detached.mjs';
import { readWhatWasShown } from '../receiver/read-door.mjs';
import { sessionMember } from '../receiver/session-member.mjs';
import { recordTurnBeside } from '../receiver/state-door.mjs';
import { stepTells } from '../receiver/step-told.mjs';
import { GIVEN_UP, byDeadline, stepDeadline, turnRecordedBy } from '../receiver/step-wait.mjs';
import { timesPrompted } from '../receiver/transcript.mjs';
import { receiverRuns } from './receiver-task.mjs';
import { fileApart, promptKept } from '../receiver/turn-command.mjs';
import { composeEventAnswer, serialiseAgyAnswer } from './event-answer.mjs';
import { formatBoardCommand, memberIdentity } from './member-brief.mjs';
import { becomesNewest, reachDecision } from './reach-decision.mjs';
import { receiverCommand, stopInstruction } from './receiver-command.mjs';
import { begunByAPrompt, keptTurnStarts, turnStartsFile, withTurnBegun } from './turn-starts.mjs';

/**
 * Each hook agy runs, by the name `board-agy-hook` is given: the agy event it is run for, how it
 * answers an event of its session's member, each of `answers` giving contribution(s) to `composeEventAnswer` as the part it
 * is named for, which is credited where it throws and stops no other, whether it records the turn in its own read step (`readStep`),
 * which keeps the reads shown before the turn waits on the board, and whether it records the turn
 * after they ran (`recordsTurnAfterAnswer`). `pre-invocation` sets `recordsTurnAfterAnswer` so
 * `ownPresence` is read before `recordLayer('turn-started')`: recording `turn-started` first marks
 * the member `working` (`present: true`), which would mask a missing receiver on a resumed
 * conversation that had no `SessionStart`.
 */
const HOOKS = {
  'session-start': { event: 'SessionStart', answers: { receiver: startConversation } },
  'pre-invocation': { event: 'PreInvocation', answers: { receiver: preInvocationReach, conversation: tellOfThePrompt }, recordsTurnAfterAnswer: true },
  'post-invocation': { event: 'PostInvocation', answers: { turn: markFramedMessagesRead }, recordsTurnInItsReadStep: true },
  stop: { event: 'Stop', answers: { conversation: fileTheTurn, receiver: sendBackToStartReceiver } },
};

/**
 * Answers one event of an agy hook, as the member the environment names, for the plugin's door
 * `board-agy-hook`. Each hook first records what the event it is run for means for the
 * conversation's turn, as the `agy` row maps it (`recordTurnBeside`), so the event runs no second
 * command, and then answers it, both by one deadline made as the hook starts (`stepDeadline`), so
 * nothing the hook does waits on the board past it. Whatever
 * the board answers, what it prints is valid for the event: a failure, of the board or of the
 * event's shape, is reported in `stderr`, which agy logs, and the hook prints `{}`, so agy
 * goes on as it would without the plugin; a turn event that cannot be recorded by the step's bound
 * (`turnRecordedBy`) is reported there too, as `stepTells` says it, and the hook still answers. A session with no `BOARD_MEMBER` is not on the board, and a hook
 * in a subagent's conversation is not the session's: each prints `{}` and opens no board.
 *
 * @param {string} name `session-start`, `pre-invocation`, `post-invocation` or `stop`
 * @param {object} input
 * @param {Record<string, string | undefined>} input.env the session's environment: `BOARD_MEMBER`,
 *   and `PLUGIN_ROOT`, the plugin's folder, which agy sets for its hooks
 * @param {string} input.input the event, a JSON object on standard input
 * @param {{ board: () => Promise<{ port: object, timing: object }>, port: () => Promise<object>, keptReads: (member: import('../member-id.mjs').MemberId) => Promise<import('../receiver/read-door.mjs').KeptReads>, begunTurns: (member: import('../member-id.mjs').MemberId) => Promise<import('../receiver/read-door.mjs').KeptReads>, clock: import('../system-clock.mjs').Clock, readFile: (path: string) => Promise<string>, writeFile: (path: string, text: string) => Promise<void>, harnessProcess: () => Promise<object | undefined>, eventTime: () => Promise<number> }} input.io
 *   the board and its port, opened where a hook needs them, the reads and the turns begun kept on this machine for a member, the files of the conversation: its
 *   transcript, and the records the hooks keep, whose folder `writeFile` makes where it is missing; and
 *   the agy process the hook runs in, its parent, undefined where it cannot be read; and when the
 *   event was made, as the hook's process started
 * @returns {Promise<{ stdout: string, stderr: string, gaveUp?: true }>} what the hook prints and reports, and whether it
 *   gave up on a wait on the board at its deadline
 * @throws {BoardRefusal} `bad-invocation` for a name that is no hook of the plugin
 */
export async function agyHook(name, { env, input, io }) {
  if (!Object.hasOwn(HOOKS, name)) throw new BoardRefusal('bad-invocation', `there is no hook ${JSON.stringify(name)}; the hooks are ${Object.keys(HOOKS).join(', ')}`);
  const { event: eventName, answers, recordsTurnInItsReadStep = false, recordsTurnAfterAnswer = false } = HOOKS[name];
  const emptyStdout = serialiseAgyAnswer(eventName, composeEventAnswer([]));
  try {
    const member = sessionMember({ env });
    if (member === undefined) return { stdout: emptyStdout, stderr: '' };
    const event = eventOf(input);
    if (event.conversationId !== event.rootConversationId) return { stdout: emptyStdout, stderr: '' };
    const turn = async () => recordTurnBeside({
      board: io.board,
      member,
      turn: () => {
        const kind = meaningOf(harnessRow('agy'), eventName);
        return kind === undefined ? undefined : { kind, session: SessionId.parse(event.conversationId) };
      },
      at: await io.eventTime(),
      process: await io.harnessProcess(),
    });
    const until = stepDeadline(io.clock);
    const recordTurnNow = async () => {
      const turnRecorded = await turnRecordedBy(turn, until, io.clock);
      return {
        part: 'turn',
        stderr: toldLine(name, stepTells(turnRecorded, meaningOf(harnessRow('agy'), eventName))),
        ...(turnRecorded.gaveUp === true ? { gaveUp: true } : {}),
      };
    };
    const turnBefore = recordsTurnInItsReadStep || recordsTurnAfterAnswer ? undefined : await recordTurnNow();
    const contributions = [];
    for (const [part, answer] of Object.entries(answers)) contributions.push(...await answeredOrFailure(name, part, () => answer({ name, event, input, member, pluginRoot: env.PLUGIN_ROOT, io, turn, until })));
    const turnContribution = recordsTurnAfterAnswer ? await recordTurnNow() : turnBefore;
    const composed = composeEventAnswer([turnContribution, ...contributions]);
    return {
      stdout: serialiseAgyAnswer(eventName, composed),
      stderr: composed.stderr,
      ...(composed.gaveUp ? { gaveUp: true } : {}),
    };
  } catch (error) {
    return { stdout: emptyStdout, stderr: failureLine(name, error.message) };
  }
}

/**
 * The hook's contribution(s), or a failure contribution where answering threw.
 */
async function answeredOrFailure(name, errorPart, answer) {
  try {
    const answered = await answer();
    if (answered === undefined) return [];
    return Array.isArray(answered) ? answered : [answered];
  } catch (error) {
    return [{ part: errorPart, stderr: failureLine(name, error.message) }];
  }
}

function toldLine(name, told) {
  return told === undefined ? '' : failureLine(name, told);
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
 * once the reads are kept, by `STEP_WAIT_MS`; what it left undone, as `stepTells` says it, is
 * reported on standard error, which agy logs, and the hook prints `{}` whatever came of it.
 */
async function markFramedMessagesRead({ name, input, member, io, turn, until }) {
  const step = await readWhatWasShown({ reachPort: io.port, member, harness: harnessRow('agy'), input, kept: await io.keptReads(member), clock: io.clock, until, turn, readFile: io.readFile, writeFile: io.writeFile });
  return { part: 'turn', stderr: toldLine(name, stepTells(step, meaningOf(harnessRow('agy'), 'PostInvocation'))), ...(step.gaveUp ? { gaveUp: true } : {}) };
}

/** Tells the agent which message id its prompt takes and how to say what its reply answers (`promptKept`), and keeps where the turn begins. */
async function tellOfThePrompt({ name, event, member, pluginRoot, io, until }) {
  if (event.invocationNum === 0) await keepWhereItBegins(event, io);
  const boardCommand = formatBoardCommand(path.join(requirePluginRoot(pluginRoot), 'board.mjs'));
  const { context, told, gaveUp } = await promptKept({ member, harness: harnessRow('agy'), event, name: 'PreInvocation', until, boardCommand }, io);
  return { part: 'conversation', text: context?.text, stderr: toldLine(name, told), ...(gaveUp ? { gaveUp: true } : {}) };
}

async function keepWhereItBegins(event, io) {
  const starts = withTurnBegun(await keptTurnStarts(event, io), await io.entriesOf(event.transcriptPath)());
  await io.writeFile(turnStartsFile(event), JSON.stringify(starts));
}

/** Has the turn filed once agy has ended it (`fileApart`), and reports where that could not begin. */
async function fileTheTurn({ input, io }) {
  const { stderr } = hookAnswer(await fileApart({ input, harness: 'agy', name: 'Stop' }, io));
  return { part: 'conversation', stderr };
}

/**
 * Tells the agent its member identity once per run and asks it to start the board's receiver where
 * `reachDecision` says this conversation needs one, recording the conversation as the newest of its
 * process where it becomes that (`becomesNewest`), so its receiver serves before an older conversation's.
 */
async function startConversation(context) {
  return reachOnStart({ ...context, trigger: 'session-start' });
}

/**
 * On a conversation's first model call (`invocationNum === 0`), runs the same conversation-reach
 * logic as `session-start` so a resumed conversation with no `SessionStart` is told its identity
 * and receiver instruction; subsequent model calls return nothing.
 */
async function preInvocationReach(context) {
  if (context.event.invocationNum !== 0) return [];
  return reachOnStart({ ...context, trigger: 'first-model-call' });
}

async function reachOnStart({ name, event, member, pluginRoot, io, until, trigger }) {
  const record = sendBackRecordOf(event);
  const harness = await io.harnessProcess();
  const read = await byDeadline(io.port().then(async (port) => ({ port, presence: await port.ownPresence(member) })), until, io.clock);
  if (read.late) return { part: 'receiver', stderr: failureLine(name, `its event was not answered, as ${GIVEN_UP}`), gaveUp: true };
  const { port, presence } = read.value;
  const session = SessionId.parse(event.conversationId);
  const steps = await io.entriesOf(event.transcriptPath)();
  if (becomesNewest({ trigger, begunByAPrompt: begunByAPrompt(await keptTurnStarts(event, io), steps) })) await recordAsNewest({ port, member, session, harness, until, clock: io.clock });
  const prompts = await promptsSoFar(io, event.transcriptPath);
  const runKey = runKeyOf(event.conversationId, harness);
  const now = { armed: presence.receiver?.toString() ?? null, prompts, runKey };
  const last = await lastSendBack(io, record);
  const lastStartTold = last?.startTold;
  const needBrief = last?.briefRunKey !== runKey;
  const needReceiver = reachDecision({ presence, here: { conversation: event.conversationId, harness }, trigger, now, last: lastStartTold, receiverRuns: wasTold(last, runKey) && receiverRuns(steps) }) === 'start';
  if (!needBrief && !needReceiver) return [];
  const root = requirePluginRoot(pluginRoot);
  const contributions = [];
  if (needBrief) {
    contributions.push({
      part: 'brief',
      text: memberIdentity({ member, boardCommand: path.join(root, 'board.mjs') }),
    });
  }
  if (needReceiver) {
    const command = receiverCommand({ pluginRoot: root, member: member.toString() });
    contributions.push({ part: 'receiver', text: stopInstruction(command) });
  }
  const next = {
    ...(needBrief ? { briefRunKey: runKey } : last?.briefRunKey === undefined ? {} : { briefRunKey: last.briefRunKey }),
    ...(needReceiver ? { startTold: { ...now, trigger } } : lastStartTold === undefined ? {} : { startTold: lastStartTold }),
    ...(last?.stopTold === undefined ? {} : { stopTold: last.stopTold }),
  };
  await io.writeFile(record, JSON.stringify(next));
  return contributions;
}

/**
 * Records `session` as the newest conversation of the agy process `harness`, where that could be read. Where the board did
 * not take the record, the conversation that served goes on serving, its receiver running, and this one's stands by, so
 * the member stays reachable; the next prompt typed in this one records it again.
 */
async function recordAsNewest({ port, member, session, harness, until, clock }) {
  if (harness === undefined) return;
  try {
    await byDeadline(port.startRun(member, session, { holder: harness, keptForItsHolder: true, newestOfItsProcess: true }), until, clock);
  } catch {
    // The turn event the same hook records meets the same board, and reports why it could not be reached.
  }
}

/**
 * Sends the agent back to start a receiver as `reachDecision` says, remembering in the conversation's
 * own folder, which agy gives its hooks for their state, what stood when it did. The record is
 * written before the answer, so a send-back it could not record is never made. Only the read of the
 * board ends by the hook's deadline: once the hook has decided, the local write and the answer go on,
 * so no send-back is remembered that was not made.
 *
 * The armed receiver, presence and the session and harness process they are for are read from one
 * state of the member's own record as its last write left it (`ownPresence`), so a receiver's arming
 * is never read as armed and not yet present, which would send the agent back a second time, and an
 * arming a lagging read has not seen is never missed, which would leave the session without one.
 */
async function sendBackToStartReceiver({ name, event, member, pluginRoot, io, until }) {
  const record = sendBackRecordOf(event);
  const harness = await io.harnessProcess();
  const read = await byDeadline(io.port().then((port) => port.ownPresence(member)), until, io.clock);
  if (read.late) return { part: 'receiver', stderr: failureLine(name, `its event was not answered, as ${GIVEN_UP}`), gaveUp: true };
  const presence = read.value;
  const here = { conversation: event.conversationId, harness };
  const runKey = runKeyOf(event.conversationId, harness);
  const now = { armed: presence.receiver?.toString() ?? null, prompts: timesPrompted(await io.readFile(event.transcriptPath)), runKey };
  const last = await lastSendBack(io, record);
  if (reachDecision({ presence, here, trigger: 'turn-end', now, last: last?.stopTold, receiverRuns: wasTold(last, runKey) && receiverRuns(await io.entriesOf(event.transcriptPath)()) }) === 'nothing') return undefined;
  const command = receiverCommand({ pluginRoot: requirePluginRoot(pluginRoot), member: member.toString() });
  const next = {
    ...(last?.briefRunKey === undefined ? {} : { briefRunKey: last.briefRunKey }),
    ...(last?.startTold === undefined ? {} : { startTold: last.startTold }),
    stopTold: now,
  };
  await io.writeFile(record, JSON.stringify(next));
  return { part: 'receiver', decision: 'continue', text: stopInstruction(command) };
}

function runKeyOf(conversationId, harness) {
  return harness ? `${conversationId}@${harness.host}:${harness.pid}:${harness.startedAt}` : conversationId;
}

/** Whether `told`, what the conversation keeps of its tellings, holds one of the agy process of `runKey`. */
const wasTold = (told, runKey) => runKey !== undefined && [told?.startTold, told?.stopTold].some((telling) => telling?.runKey === runKey);

async function promptsSoFar(io, transcriptPath) {
  if (typeof transcriptPath !== 'string' || transcriptPath === '') return 0;
  try {
    return timesPrompted(await io.readFile(transcriptPath));
  } catch (error) {
    if (error?.code === 'ENOENT') return 0;
    throw error;
  }
}

/** @throws {BoardRefusal} `bad-invocation` for an event without the conversation's own folder */
function sendBackRecordOf({ artifactDirectoryPath }) {
  if (typeof artifactDirectoryPath !== 'string' || artifactDirectoryPath === '') {
    throw new BoardRefusal('bad-invocation', 'the event names no artifactDirectoryPath, the conversation\'s folder where the plugin remembers sending the agent back');
  }
  return `${artifactDirectoryPath}/scratch/agent-board-send-back.json`;
}

/** @returns {Promise<{ briefRunKey?: string, startTold?: { armed: string | null, prompts: number, runKey?: string, trigger?: string }, stopTold?: { armed: string | null, prompts: number, runKey?: string } } | undefined>} undefined where the conversation never recorded a telling */
async function lastSendBack(io, record) {
  try {
    const parsed = JSON.parse(await io.readFile(record));
    if (parsed && typeof parsed === 'object' && Object.hasOwn(parsed, 'armed') && !Object.hasOwn(parsed, 'startTold') && !Object.hasOwn(parsed, 'stopTold')) {
      return {
        ...(parsed.briefRunKey === undefined ? {} : { briefRunKey: parsed.briefRunKey }),
        stopTold: { armed: parsed.armed, prompts: parsed.prompts, ...(parsed.runKey === undefined ? {} : { runKey: parsed.runKey }) },
      };
    }
    return parsed;
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

function requirePluginRoot(pluginRoot) {
  if (!pluginRoot) throw new BoardRefusal('bad-invocation', 'PLUGIN_ROOT, the plugin\'s folder, is not set, so the receiver command cannot be named');
  return pluginRoot;
}
