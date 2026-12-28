import { saidOfMember } from '../adapter.mjs';
import { Answer, asRefusal, reasonOfRefusal } from '../command.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { BoardId } from '../ids.mjs';
import { Command } from '../contract.mjs';
import { MEMBER_REFUSALS, REQUEST_REFUSALS } from '../subcommands.mjs';
import { HARNESS_ROWS, eventNameOf, harnessRow, meaningOf, receiverReadsEvent, requireEventName, runsInBackground, sessionOf, runStartOf, stateDoorReadsEvent } from './harness-rows.mjs';
import { readWhatWasShown } from './read-door.mjs';
import { GIVEN_UP, STEP_WAIT_MS, byDeadline, stepDeadline, timeLeftOf } from './step-wait.mjs';
import { stepTells } from './step-told.mjs';
import { detaches, harnessToWatch, hookAnswer } from './detached.mjs';
import { receive } from './receiver.mjs';
import { starterHears, unheardNotice } from './unheard.mjs';
import { NOT_ON_THE_BOARD, sessionMember } from './session-member.mjs';
import { endsTurn, harnessEndOf, recordHarnessEnd, recordTurn, recordTurnBeside, releasedFor, turnOfNamed } from './state-door.mjs';

/** What every door a harness runs, acting as its session's member, may be refused for. */
const DOOR_REFUSALS = Object.freeze({
  ...MEMBER_REFUSALS,
  'bad-member': '--as or BOARD_MEMBER is not a member id',
  'bad-invocation': 'an argument or the event is missing, malformed or not what the harness gives, or --harness names no harness the board supports; `why` says which',
});

/** The harnesses whose rows are as `holds` says, by name, so a contract names them as the rows are. */
const harnessesWhere = (holds) => Object.keys(HARNESS_ROWS).filter((name) => holds(HARNESS_ROWS[name])).join(', ').replace(/, (?=[^,]*$)/, ' and ');

const handingOverOn = (stream) => harnessesWhere(({ handOver }) => handOver.stream === stream);

/**
 * `board-receive`: one receiver of a member's session, a door the harness runs (`harnessDoor`). It
 * learns its session where its harness's
 * row says, from the event on standard input, from `--session` or from the environment, and does not start without one;
 * it learns whether it starts a new run of the session the same way, from the event or `--session-start`.
 * It records no turn and writes no read: the harness's synchronous doors do, as its user waits on
 * them. One started for an event that ends the session's turn (`endsTurn`), named by the event or by
 * `--event`, arms only where the session needs a receiver of its own (`armingGrounds`). In a session
 * where its harness runs no receiver in the background (`runsInBackground`), as Claude Code's print
 * mode, it arms nothing and ends `not-armed`. It wakes the session as `receive` says, at most once
 * per the board's configured wake interval, and asks again for the reads the member keeps on this
 * machine as it serves. It prints one JSON value when it ends, `{ handedOver, failed, ended }`. A row that hands over
 * by exiting exits with that row's status and puts the wake's text, or the note that renews the
 * receiver, where the row says: on standard error, or as `text` in the printed value. Where its
 * harness waits on its hooks, the hook starts the receiver apart from itself (`detaches`) and answers
 * as `hookAnswer` says; the receiver so started is given `--harness-process` and watches that process.
 * A receiver that ends by an error its starter no longer hears tells its session why (`unheardNotice`).
 */
export const RECEIVE = harnessDoor({
  name: 'board-receive',
  form: '[--session <name>] [--session-start <name>] [--event <name>] [--timeout <ms>] [--harness-process <process>]',
  does: [
    "Hands the member's messages to its session as they come: the unread ones this run of the session was not handed yet, oldest first, no oftener than the board's wake interval.",
    `On ${harnessesWhere(({ handOver }) => handOver.by === 'exit')} it ends once it has handed some over, and its harness has the next receiver started; on ${harnessesWhere(({ handOver }) => handOver.by === 'command')} it goes on.`,
    `On ${harnessesWhere(({ earliestWake }) => earliestWake > 0)} it hands nothing over in its first second, as the harness would show its agent the message twice.`,
    `On ${harnessesWhere(({ run }) => run.from === 'process')}, whose process holds several conversations, each with a receiver of its own, the one of the conversation last prompted hands messages over, and the others stand by: they run on, hand nothing over, and take over once their conversation is prompted or that one is gone. One standing by waits for a board it cannot reach.`,
    'It also ends when the session ends or a newer receiver of its conversation replaces it, and, waking nobody, --timeout milliseconds after the command started, where it had reached the board by then; one that had not is refused `no-board` then.',
    'On a NATS board it records that it ended as long as the server answers; once the server has left it without an answer for 5 seconds, past its stop or its --timeout, it is refused `no-board`, and the member reads as listening until the receiver\'s lease lapses.',
    "It records no turn and marks nothing read that a session was shown: the harness's other doors do. As it serves, it asks the board again for each read the member keeps on this machine.",
    `On ${harnessesWhere(receiverReadsEvent)} the event comes on standard input. On ${harnessesWhere(({ session }) => session.from === 'argument')} --session names the session; on ${harnessesWhere(({ session }) => session.from === 'environment')} the session comes from the environment; on ${harnessesWhere(({ eventName }) => eventName.from === 'argument')} --event names the event; on ${harnessesWhere(({ run }) => run.from === 'argument')} --session-start gives the reason a session started.`,
    `On ${harnessesWhere(({ hook }) => hook.waits)}, which waits for its hooks to end, the hook starts the receiver apart from itself, giving it --harness-process, and ends once that one listens.`,
  ].join(' '),
  prints: [
    'One JSON value when it ends: { handedOver, failed, ended }, `ended` saying why, such as `handed-over`, `newer-receiver` or `timeout`, or for one that never listened `not-needed` (at the end of a turn, one already serves the session), `not-armed` (its harness runs none in the background here) or `harness-process-unknown` (it could not read which harness process it serves).',
    `The messages it hands over are on standard error, exit 2, on ${handingOverOn('stderr')}; in the value's \`text\` on ${handingOverOn('stdout')}; and in place of the value on ${handingOverOn('stdout-alone')}.`,
  ].join(' '),
  refuses: { 'no-harness-process': 'the hook would start a receiver apart from itself and cannot read the harness process to have it watch, so none was started' },
  run: async ({ member, harness, session: argument, sessionStart, event, timeout, harnessProcess: watching }, io) => {
    const timeLeft = timeLeftOf(io.clock, timeout);
    const input = receiverReadsEvent(harness) ? await io.readStdin() : '';
    const session = sessionOf(harness, { input, argument, env: io.env });
    const runStart = runStartOf(harness, { input, sessionStart });
    const atTurnEnd = endsTurn(harness, { input, event });
    if (detaches(harness, watching)) return hookAnswer(await io.detach({ input, harnessProcess: harnessToWatch(await io.harnessProcess()) }));
    const given = io.receiverEffects({ watching, conversations: harness.conversations, session });
    let served = false;
    const effects = { ...given, serving: () => { served = true; return given.serving(); } };
    const asking = new Set();
    try {
      return leftAskingIf(asking, await received(asking, { member, harness, session, runStart, atTurnEnd, timeLeft, effects }, io));
    } catch (error) {
      await toldIfUnheard({ harness, session, error, effects, served });
      if (asking.size === 0) throw error;
      return new Answer(null, { refusal: error, gaveUp: true });
    }
  },
});

/**
 * Runs the receiver, as `RECEIVE` says, answering what it did; its asks are held in `asking` while they wait on the board, so the door knows
 * on every way it ends, a thrown error included, whether one is left waiting.
 */
async function received(asking, { member, harness, session, runStart, atTurnEnd, timeLeft, effects }, io) {
  const kept = await io.keptReads(member);
  if (!runsInBackground(harness, io.env)) return new Answer(NOT_ARMED);
  const { port, wakeInterval, timing } = await io.board({ timeout: timeLeft(), finishingStop: effects.stop });
  const receiving = receive({ port, member, harness, session, runStart, atTurnEnd, timeout: timeLeft(), interval: wakeInterval, presence: timing.leases.presence, turnLease: timing.leases.turn, harnessEnd: timing.leases.harnessEnd, receiver: BoardId.fresh(timing.clock), kept, effects, asking });
  try {
    return answerFor(await receiving);
  } catch (error) {
    if (effects.stop?.aborted && error === effects.stop.reason) return new Answer(STOPPED_UNREACHED);
    throw error;
  }
}

/** A door's answer, saying it gave up where an ask it made still waits on the board, so its process ends without closing the board (`ended`). */
function leftAskingIf(asking, result) {
  if (asking.size === 0) return result;
  const answer = result instanceof Answer ? result : new Answer(result);
  return new Answer(answer.value, { exitCode: answer.exitCode, stderr: answer.stderr, stdout: answer.stdout, refusal: answer.refusal, gaveUp: true });
}

/** Tells the receiver's session why it ended by `error`, where whoever started it no longer hears it (`starterHears`, `unheardNotice`). */
async function toldIfUnheard({ harness, session, error, effects, served }) {
  const heard = starterHears({ startedApart: effects.startedApart, served, reading: effects.starterReads() });
  const notice = unheardNotice(harness, { session, error, heard });
  if (notice !== undefined) await effects.run(notice);
}

/**
 * `board-read`: the read door of an event that shows what a session's model was shown, for a harness
 * whose receiver runs on its own, a door the harness runs (`harnessDoor`). It runs the read step
 * (`readStep`), which keeps the reads shown before anything waits on the board and, where the
 * harness's row maps that event, as Codex's prompt event starts a turn, records the turn event
 * (`recordTurnBeside`), so the event runs no second command; a turn event it cannot record, refused,
 * failed or given up on at the deadline, is reported as `turnFailed` beside what it read, and stops
 * no read. Whatever the step left undone, a read and the turn's event, is told to its user in one
 * sentence (`stepTells`). A refusal of the board's, rather than of one message, is the door's
 * refusal, in its harness's shape (`inHarnessShape`), the reads it concerned kept all the same; and
 * where the step gave up on an ask at the deadline the process ends without closing the board (`ended`).
 */
export const READ = harnessDoor({
  name: 'board-read',
  form: '[--timeout <ms>]',
  does: `Marks read, as the member, each message shown in the harness's event on standard input, and records what the event means for the session's turn, where it means anything. It waits until the board's forwarder has recorded each read, for ${STEP_WAIT_MS / 1000} seconds at most, or for --timeout milliseconds where that is shorter; a read not recorded by then stays on the board for the forwarder, and one not answered by then stays kept on this machine. A refusal of the board's, such as one of the member's credential, refuses the command, and the reads it concerned stay kept.`,
  prints: '{ read, queued, refused, kept }: the ids recorded, those waiting for the forwarder, { id, refused } for each the board would not mark, and those not answered by --timeout or at all, kept on this machine and asked for again at the member\'s next read step here, with `readFailed` saying why; with `turnFailed`, saying why, where the turn was not recorded.',
  refuses: { 'outbox-full': REQUEST_REFUSALS['outbox-full'] },
  run: async ({ member, harness, timeout }, io) => {
    const input = await io.readStdin();
    const board = () => io.board({ timeout });
    const turn = async () => recordTurnBeside({ board, member, harness, given: { input, env: io.env }, at: await io.eventTime(), process: await io.harnessProcess() });
    const { refusal, gaveUp, ...outcome } = await readWhatWasShown({ reachPort: async () => (await board()).port, member, harness, input, kept: await io.keptReads(member), clock: io.clock, until: stepDeadline(io.clock, timeout), turn, readFile: io.readFile, writeFile: io.writeFile });
    return new Answer(outcome, { refusal: refusal && new BoardRefusal(refusal.code, refusal.message), gaveUp, told: stepTells({ ...outcome, refusal }, meaningOf(harness, eventNameOf(harness, { input }))) });
  },
});

/**
 * `board-state`: the state door a harness runs on its turn's events (`harnessDoor`). It records what the event means
 * for the member's record by the harness's row (`turnOfNamed`), nothing for an event the row does
 * not map, records the end of the harness process it runs in where the row names the event as its
 * harness's end (`harnessEndOf`), which a record that names another process leaves as it is, and prints the member's state as `board state` does. The turn is this door's whole work,
 * so a turn event it cannot record is refused, not reported beside it.
 */
export const STATE = harnessDoor({
  name: 'board-state',
  form: '[--session <name>] [--event <name>] [--timeout <ms>] [--hand-again <msgs>]',
  does: `Records what the harness's event means for the member: its turn started, goes on or ended, or its harness ended. An event that means none of these records nothing. With --hand-again, ids separated by commas, it then releases those messages from the session's run, as where its harness took them back from the conversation unshown, so the run's receiver hands each still unread again at its next look. On ${harnessesWhere(stateDoorReadsEvent)} the event comes on standard input. On ${harnessesWhere(({ eventName }) => eventName.from === 'event')} it names itself and its session there; on ${harnessesWhere(({ eventName }) => eventName.from === 'argument')} --event names it, with --session on ${harnessesWhere(({ session }) => session.from === 'argument')} and the environment on ${harnessesWhere(({ session }) => session.from === 'environment')}.`,
  prints: `The member's state after it, { state, since, means }, with \`retiredTo\` where it is retired, as \`board state\` prints it, with --hand-again also \`released\`: the ids released, or none where the board refused the release, which leaves them to be asked for again and tells its user why on standard error. Where the board has not answered within ${STEP_WAIT_MS / 1000} seconds, or --timeout milliseconds where that is shorter, as for a hook its harness ends sooner, { unrecorded }, and the process ends once its output is written; the event may still be recorded. An event within a turn that could not be recorded, refused or not answered, tells its user nothing, as the turn's next event records the turn and its end tells why where it cannot; it answers its refusal as { refused, why }, exit 0.`,
  refuses: {},
  run: async ({ member, harness, session, event, timeout, handAgain }, io) => {
    const input = stateDoorReadsEvent(harness) ? await io.readStdin() : '';
    const eventName = requireEventName(harness, { input, argument: event });
    const turn = turnOfNamed(harness, eventName, { input, session, env: io.env });
    const end = harnessEndOf(harness, eventName, { input, session, env: io.env });
    const recorded = async () => {
      await recordTurn({ board: io.board, member, turn, at: await io.eventTime(), process: await io.harnessProcess() });
      await recordHarnessEnd({ board: io.board, member, end, harnessProcess: io.harnessProcess });
      const { refusal, ...released } = await releasedFor({ board: io.board, member, harness, given: { input, session, env: io.env }, ids: handAgain });
      const port = await io.port();
      const value = { ...await saidOfMember(port, member, await port.memberState(member)), ...released };
      return refusal === undefined ? value : new Answer(value, { told: notReleasedTold(refusal) });
    };
    return stateRecordedBy(recorded(), end === undefined ? turn?.kind : 'harness-ended', stepDeadline(io.clock, timeout), io.clock);
  },
});

/**
 * The member's state once `work` has recorded the event, by `until`, the step's deadline (`stepDeadline`). Where
 * the bound comes first, `{ unrecorded }`, given up as a read step is, so the process ends once its
 * output is written, with what its user is told of the event (`stepTells`). An event within a turn
 * that is refused answers its refusal as its value and tells nothing, as `stepTells` says of one.
 */
async function stateRecordedBy(work, event, until, clock) {
  try {
    const done = await byDeadline(work, until, clock);
    return done.late ? new Answer({ unrecorded: GIVEN_UP }, { gaveUp: true, told: stepTells({ turnFailed: GIVEN_UP }, event) }) : done.value;
  } catch (error) {
    if (event === 'in-turn' && !isBadInvocation(error)) return new Answer(refusedValue(asRefusal(error)));
    throw error;
  }
}

/** What the user is told where the board refused to release the messages to hand again; the turn's event was recorded. */
const notReleasedTold = (refusal) => `the messages your harness took back were not released to be handed again, as the board refused (${refusal.code}: ${refusal.message}); they are asked for again at the end of your next answered turn`;

const isBadInvocation = (error) => error instanceof BoardRefusal && error.code === 'bad-invocation';

/**
 * A door a harness runs in its sessions, `<command> [--as <id>] --harness <name> <form>`: its
 * contract says how it learns its member, and its `run` is given the member (`sessionMember`) and the
 * harness's row (`harnessRow`). A name with no row is refused before anything else; in a session no
 * member's, the door opens no board and answers `NOT_ON_THE_BOARD`. Every other answer, a refusal
 * included, is put in its harness's shape (`inHarnessShape`), so its user is told what the row says
 * they are told; a bad invocation is refused as every command's is, with the contract.
 */
export function harnessDoor({ name, form, does, prints, refuses, run }) {
  return new Command({
    form: `[--as <id>] --harness <name> ${form}`,
    does: `${does} The member is --as, or BOARD_MEMBER where --as is not given.`,
    prints: `${prints} In a session neither names a member of, { onBoard: false, means }, having done nothing. On ${harnessesWhere(({ hook }) => hook.output === 'systemMessage')}, nothing on standard output, or where the user must be told something, such as why the board refused the command, { systemMessage }, and beside it or alone what the session's agent is told, exit 0. Elsewhere a refusal is its reason on standard error, exit 1. A bad invocation is refused there on every harness, exit 1, with this contract after it; --help goes there too.`,
    refuses: { ...DOOR_REFUSALS, ...refuses },
    forHarness: true,
    run: async ({ as, harness: harnessName, ...given }, io) => {
      const harness = harnessRow(harnessName);
      try {
        const member = sessionMember({ as, env: io.env });
        return inHarnessShape(harness, name, member === undefined ? NOT_ON_THE_BOARD : await run({ ...given, member, harness }, io));
      } catch (error) {
        if (isBadInvocation(error)) throw error;
        return inHarnessShape(harness, name, new Answer(null, { refusal: error }));
      }
    },
  });
}

/**
 * A door's answer as its harness takes a hook's output (`hook.output`): for `value`, the answer
 * itself, with what its user must be told on standard error where nothing else is there; for
 * `systemMessage`, the value kept for its caller in the process and on standard output nothing but
 * what a door of the same row printed for it, as a hook passes on its receiver's, or what the user must be told, a refusal's reason
 * where nothing else is, as `{ systemMessage }`, and what the session's agent is told, as the `additionalContext` of its prompt hook, exit 0, the exit status of a hand-over,
 * standard error and a give-up kept.
 */
export function inHarnessShape(harness, name, result) {
  const answer = result instanceof Answer ? result : new Answer(result);
  const { told, context, refusal, gaveUp, exitCode, stderr, stdout } = answer;
  if (harness.hook.output === 'value') return new Answer(answer.value, { exitCode, stdout, refusal, gaveUp, stderr: stderr ?? (told === undefined ? undefined : `${name}: ${told}\n`) });
  const message = told ?? (refusal === undefined ? undefined : reasonOfRefusal(name, asRefusal(refusal).code, asRefusal(refusal).message));
  const said = {
    ...(message === undefined ? {} : { systemMessage: `agent-board: ${message}` }),
    ...(context === undefined ? {} : { hookSpecificOutput: { hookEventName: context.event, additionalContext: context.text } }),
  };
  return new Answer(refusal === undefined ? answer.value : refusedValue(asRefusal(refusal)), { exitCode, stderr, gaveUp, stdout: Object.keys(said).length === 0 ? (stdout ?? '') : `${JSON.stringify(said)}\n` });
}

/** A refusal as the value a door answers in its place, as a refused command's value says it. */
function refusedValue({ code, message, details }) {
  return { refused: code, why: message, ...details };
}

/** What a receiver that arms nothing, where its harness runs none in the background, hands over and why it ends. */
const NOT_ARMED = Object.freeze({ handedOver: [], failed: [], ended: 'not-armed' });

/** What a receiver told to stop before it first reached its board answers: it armed nothing, so it has no end to record. */
const STOPPED_UNREACHED = Object.freeze({ handedOver: [], failed: [], ended: 'stopped' });

/** Where an exit row's framed text goes in the ended receiver's output. */
const EXIT_STREAMS = {
  stderr: (value, { status, text }) => new Answer(value, { exitCode: status, stderr: text }),
  stdout: (value, { status, text }) => new Answer({ ...value, text }, { exitCode: status }),
  'stdout-alone': (value, { status, text }) => new Answer(value, { exitCode: status, stdout: text }),
};

function answerFor({ exit, ...value }) {
  return exit === undefined ? value : EXIT_STREAMS[exit.stream](value, exit);
}
