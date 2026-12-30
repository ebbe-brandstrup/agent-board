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
import { lastStarted } from './receiver-task.mjs';
import { fileApart, promptKept } from '../receiver/turn-command.mjs';
import { attachedReceiverFile, parseAttachedReceiver } from './attached-receiver.mjs';
import { composeEventAnswer, serialiseAgyAnswer } from './event-answer.mjs';
import { formatBoardCommand, memberIdentity } from './member-brief.mjs';
import { countsAsPrompted, reachNow } from './reach-decision.mjs';
import { receiverCommand, startInstruction, stopInstruction } from './receiver-command.mjs';
import { begunByAPrompt, keptTurnStarts, turnStartsFile, withTurnBegun } from './turn-starts.mjs';

/**
 * Each hook agy runs, by the name `board-agy-hook` is given: the agy event it is run for, and its parts, which run in this
 * order, each giving contribution(s) to `composeEventAnswer` as the part it is named for.
 *
 * - `before`: what needs neither the turn's record nor what the hook decides.
 * - The turn's record, unless `recordsTurnInItsReadStep`: the hook then records the turn in its own read step (`readStep`),
 *   which keeps the reads shown before the turn waits on the board.
 * - `receiver`: whether to ask for a receiver, decided from the record just written, with nothing between the two. A receiver that
 *   ends after that write goes unseen.
 * - `after`: what may take its time. `stop` has none: agy holds what a receiver hands over from a failed turn's end until its
 *   user types, unless the agent is sent back, so that hook ends as soon as it has decided.
 *
 * A part that throws is credited with its failure and stops no other.
 */
const HOOKS = {
  'session-start': { event: 'SessionStart', receiver: startConversation },
  'pre-invocation': { event: 'PreInvocation', receiver: preInvocationReach, after: { conversation: tellOfThePrompt } },
  'post-invocation': { event: 'PostInvocation', after: { turn: markFramedMessagesRead }, recordsTurnInItsReadStep: true },
  stop: { event: 'Stop', before: { conversation: fileTheTurn }, receiver: sendBackToStartReceiver },
};

/**
 * Answers one event of an agy hook, as the member the environment names, for the plugin's door
 * `board-agy-hook`. Each hook records what the event it is run for means for the
 * conversation's turn, as the `agy` row maps it (`recordTurnBeside`), so the event runs no second
 * command, and answers it, both by one deadline (`stepDeadline`), made once what comes before the board is asked anything
 * is done, so nothing the hook does waits on the board past it. Whatever
 * the board answers, what it prints is valid for the event: a failure, of the board or of the
 * event's shape, is reported in `stderr`, which agy logs, and the hook prints `{}`, so agy
 * goes on as it would without the plugin; a turn event that cannot be recorded by the step's bound
 * (`turnRecordedBy`) is reported there too, as `stepTells` says it, and the hook still answers. What a hook decides
 * from the member's record it takes from the record its own turn event left (`written`), and asks the board for it only where
 * it recorded none, so a board that answers one operation by the deadline is slow, not out of reach. A session with no `BOARD_MEMBER` is not on the board, and a hook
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
  const { event: eventName, before = {}, receiver, after = {}, recordsTurnInItsReadStep = false } = HOOKS[name];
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
    const given = { name, event, input, member, pluginRoot: env.PLUGIN_ROOT, io, turn };
    const contributionsOf = async (parts, more) => {
      const contributions = [];
      for (const [part, answer] of Object.entries(parts)) contributions.push(...await answeredOrFailure(name, part, () => answer({ ...given, ...more })));
      return contributions;
    };
    const first = await contributionsOf(before);
    const until = stepDeadline(io.clock);
    const recordTurnNow = async () => {
      const turnRecorded = await turnRecordedBy(turn, until, io.clock);
      const contribution = {
        part: 'turn',
        stderr: toldLine(name, stepTells(turnRecorded, meaningOf(harnessRow('agy'), eventName))),
        ...(turnRecorded.gaveUp === true ? { gaveUp: true } : {}),
      };
      return { contribution, written: turnRecorded.written };
    };
    const { contribution: turnContribution, written } = recordsTurnInItsReadStep ? {} : await recordTurnNow();
    const asked = receiver === undefined ? [] : await contributionsOf({ receiver }, { written, until });
    const last = await contributionsOf(after, { until });
    const composed = composeEventAnswer([...first, turnContribution, ...asked, ...last]);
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
 * this conversation needs one, both as `reachNow` says, recording the conversation as prompted where it
 * was (`countsAsPrompted`), so its receiver serves before those of the conversations prompted earlier.
 */
async function startConversation(context) {
  return tellBesideTheNextCall({ ...context, trigger: 'session-start' });
}

/**
 * Does the same as `session-start` before each model call, so a conversation taken up with no `SessionStart` is told of its
 * member and its receiver, and one whose receiver ended to hand it a message is asked for the next beside that message.
 */
async function preInvocationReach(context) {
  return tellBesideTheNextCall({ ...context, trigger: context.event.invocationNum === 0 ? 'first-model-call' : 'later-model-call' });
}

async function tellBesideTheNextCall({ name, event, member, pluginRoot, io, written, until, trigger }) {
  const file = toldRecordOf(event);
  const harness = await io.harnessProcess();
  const read = await ownPresenceBy({ member, io, written, until });
  if (read.late) return { part: 'receiver', stderr: failureLine(name, `its event was not answered, as ${GIVEN_UP}`), gaveUp: true };
  const session = SessionId.parse(event.conversationId);
  const steps = await io.entriesOf(event.transcriptPath)();
  if (countsAsPrompted({ trigger, begunByAPrompt: begunByAPrompt(await keptTurnStarts(event, io), steps) })) await recordAsPrompted({ member, session, harness, until, io });
  const kept = await keptOf(io, file);
  const attached = await attachedOf(io, event);
  const { briefs, asks, keeps } = reachNow(kept, { trigger, presence: read.value, here: { conversation: event.conversationId, harness }, started: lastStarted(steps), prompts: await promptsSoFar(io, event.transcriptPath), attached });
  const contributions = [];
  if (briefs) contributions.push({ part: 'brief', text: memberIdentity({ member, boardCommand: path.join(requirePluginRoot(pluginRoot), 'board.mjs') }) });
  if (asks) contributions.push({ part: 'receiver', text: startInstruction(receiverCommandOf(pluginRoot, member)) });
  await keep(io, file, kept, keeps);
  return contributions;
}

/** The member's own presence (`ownPresence`), of the record the hook's turn event left where it recorded one, or `{ late: true }` where the board did not answer by `until`. */
async function ownPresenceBy({ member, io, written, until }) {
  return byDeadline(io.port().then((port) => port.ownPresence(member, { written })), until, io.clock);
}

/**
 * Records `session` as prompted under the agy process `harness`, where that could be read. Where the board did
 * not take the record, the conversation that served goes on serving, its receiver running, and this one's stands by, so
 * the member stays reachable; the next prompt typed in this one records it again.
 */
async function recordAsPrompted({ member, session, harness, until, io }) {
  if (harness === undefined) return;
  try {
    await byDeadline(io.port().then((port) => port.startRun(member, session, { holder: harness, keptForItsHolder: true, prompted: true })), until, io.clock);
  } catch {
    // The turn event the same hook records meets the same board, and reports why it could not be reached.
  }
}

/**
 * Sends the agent back to start a receiver as `reachNow` says, remembering in the conversation's
 * own folder, which agy gives its hooks for their state, what stood when it did. The record is
 * written before the answer, so a send-back it could not record is never made. Only what it asks the
 * board ends by the hook's deadline: once the hook has decided, the local write and the answer go on,
 * so no send-back is remembered that was not made.
 *
 * The armed receiver, whether it is attached or has ended, and the session and harness process it is for are read from one
 * state of the member's own record as the turn's end or a later write left it (`ownPresence`), so an
 * arming a lagging read has not seen is never missed, which would send the agent back a second time.
 */
async function sendBackToStartReceiver({ name, event, member, pluginRoot, io, written, until }) {
  const file = toldRecordOf(event);
  const harness = await io.harnessProcess();
  const read = await ownPresenceBy({ member, io, written, until });
  if (read.late) return { part: 'receiver', stderr: failureLine(name, `its event was not answered, as ${GIVEN_UP}`), gaveUp: true };
  const steps = await io.entriesOf(event.transcriptPath)();
  const prompts = timesPrompted(await io.readFile(event.transcriptPath));
  const kept = await keptOf(io, file);
  const attached = await attachedOf(io, event);
  const { asks, keeps } = reachNow(kept, { trigger: event.error ? 'failed-turn-end' : 'turn-end', presence: read.value, here: { conversation: event.conversationId, harness }, started: lastStarted(steps), prompts, attached });
  const contribution = asks ? { part: 'receiver', decision: 'continue', text: stopInstruction(receiverCommandOf(pluginRoot, member)) } : undefined;
  await keep(io, file, kept, keeps);
  return contribution;
}

const receiverCommandOf = (pluginRoot, member) => receiverCommand({ pluginRoot: requirePluginRoot(pluginRoot), member: member.toString() });

async function promptsSoFar(io, transcriptPath) {
  if (typeof transcriptPath !== 'string' || transcriptPath === '') return 0;
  try {
    return timesPrompted(await io.readFile(transcriptPath));
  } catch (error) {
    if (error?.code === 'ENOENT') return 0;
    throw error;
  }
}

/**
 * The file in which a conversation's hooks keep what they told its agent and what they saw (`Kept`).
 *
 * @throws {BoardRefusal} `bad-invocation` for an event without the conversation's own folder
 */
function toldRecordOf({ artifactDirectoryPath }) {
  if (typeof artifactDirectoryPath !== 'string' || artifactDirectoryPath === '') {
    throw new BoardRefusal('bad-invocation', 'the event names no artifactDirectoryPath, the conversation\'s folder where the plugin keeps what it told the agent');
  }
  return `${artifactDirectoryPath}/scratch/agent-board-kept-by-hooks.json`;
}

/** @returns {Promise<import('./reach-decision.mjs').Kept | undefined>} undefined where no hook kept anything yet */
async function keptOf(io, file) {
  try {
    return JSON.parse(await io.readFile(file));
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** @returns {Promise<string | undefined>} the conversation's own last attached receiver id, or undefined where none is recorded or readable */
async function attachedOf(io, { artifactDirectoryPath }) {
  try {
    return parseAttachedReceiver(await io.readFile(attachedReceiverFile(artifactDirectoryPath)));
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Writes what the conversation keeps where that differs from what it `kept`. */
async function keep(io, file, kept, keeps) {
  const next = JSON.stringify(keeps);
  if (next !== JSON.stringify(kept)) await io.writeFile(file, next);
}

function requirePluginRoot(pluginRoot) {
  if (!pluginRoot) throw new BoardRefusal('bad-invocation', 'PLUGIN_ROOT, the plugin\'s folder, is not set, so the receiver command cannot be named');
  return pluginRoot;
}
