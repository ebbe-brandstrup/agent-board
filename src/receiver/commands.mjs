import { Answer } from '../command.mjs';
import { BoardId } from '../ids.mjs';
import { Command } from '../contract.mjs';
import { MEMBER_REFUSALS, REQUEST_REFUSALS } from '../subcommands.mjs';
import { HARNESS_ROWS, harnessRow, receiverReadsEvent, requireEventName, runsInBackground, sessionOf, runStartOf, stateDoorReadsEvent } from './harness-rows.mjs';
import { readForReceiver, readWhatWasShown } from './read-door.mjs';
import { detaches, harnessToWatch, hookAnswer } from './detached.mjs';
import { receive } from './receiver.mjs';
import { starterHears, unheardNotice } from './unheard.mjs';
import { NOT_ON_THE_BOARD, sessionMember } from './session-member.mjs';
import { endsTurn, harnessEndOf, recordHarnessEnd, recordTurn, recordTurnBeside, turnOfNamed } from './state-door.mjs';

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
 * row says, from the event on standard input or from `--session`, and does not start without one;
 * it learns whether it starts a new run of the session the same way, from the event or `--session-start`.
 * One started for an event that ends the session's turn (`endsTurn`), named by the event or by
 * `--event`, records no turn, since the door has recorded the end with `board-state` and waited for
 * it, and arms only where the session needs a receiver of its own (`armingGrounds`).
 * Where its harness arms receivers from the session's events, it first records what the event
 * means for the session's turn where its row maps it (`recordTurnBeside`), as Claude Code's prompt
 * event starts a turn, so that event runs no second command, and writes read for each message framed
 * in what the event shows, as its row's `read` names; it arms whatever those steps did, reporting a failure as `turnFailed` and
 * `readFailed`. In a session where its harness runs no receiver in the background
 * (`runsInBackground`), as Claude Code's print mode, it arms nothing and ends `not-armed` once
 * those steps are done. It wakes the session as `receive` says, at most once per the board's configured wake
 * interval. It prints one JSON value when it ends, `{ read, queued, refused, readFailed?,
 * turnFailed?, handedOver, failed, ended }`, the first four as `readForReceiver` answers. A row that hands over
 * by exiting exits with that row's status and puts the wake's text, or the note that renews the
 * receiver, where the row says: on standard error, or as `text` in the printed value. Where its
 * harness waits on its hooks, the hook starts the receiver apart from itself (`detaches`) and answers
 * as `hookAnswer` says; the receiver so started is given `--harness-process` and watches that process.
 * A receiver that ends by an error its starter no longer hears tells its session why (`unheardNotice`).
 */
export const RECEIVE = harnessDoor({
  form: '[--session <name>] [--session-start <name>] [--event <name>] [--timeout <ms>] [--harness-process <process>]',
  does: [
    "Hands the member's messages to its session as they come: the unread ones this run of the session was not handed yet, oldest first, no oftener than the board's wake interval.",
    `On ${harnessesWhere(({ handOver }) => handOver.by === 'exit')} it ends once it has handed some over, and its harness has the next receiver started; on ${harnessesWhere(({ handOver }) => handOver.by === 'command')} it goes on.`,
    'It also ends when the session ends or a newer receiver replaces it, and, waking nobody, after --timeout milliseconds.',
    `Before it waits, it records what the event it is started for means for the session's turn, but for a turn's end, which \`board-state\` records, and on ${harnessesWhere(({ armedByEvents }) => armedByEvents)} marks read each message that event shows.`,
    `On ${harnessesWhere(receiverReadsEvent)} the event comes on standard input. On ${harnessesWhere(({ session }) => session.from === 'argument')} --session names the session, and --event the event; on ${harnessesWhere(({ run }) => run.from === 'argument')} --session-start gives the reason a session started.`,
    `On ${harnessesWhere(({ hook }) => hook.waits)}, which waits for its hooks to end, the hook starts the receiver apart from itself, giving it --harness-process, and ends once that one listens.`,
  ].join(' '),
  prints: [
    'One JSON value when it ends: { read, queued, refused, handedOver, failed, ended }, `ended` saying why, such as `handed-over`, `newer-receiver` or `timeout`, or for one that never listened `not-needed` (at the end of a turn, one already serves the session), `not-armed` (its harness runs none in the background here) or `harness-process-unknown` (it could not read which harness process it serves), with `turnFailed` or `readFailed` for a first step that failed.',
    `The messages it hands over are on standard error, exit 2, on ${handingOverOn('stderr')}; in the value's \`text\` on ${handingOverOn('stdout')}; and in place of the value on ${handingOverOn('stdout-alone')}.`,
  ].join(' '),
  refuses: { 'no-harness-process': 'the hook would start a receiver apart from itself and cannot read the harness process to have it watch, so none was started' },
  run: async ({ member, harness, session: argument, sessionStart, event, timeout, harnessProcess: watching }, io) => {
    const input = receiverReadsEvent(harness) ? await io.readStdin() : '';
    const session = sessionOf(harness, { input, argument });
    const runStart = runStartOf(harness, { input, sessionStart });
    const atTurnEnd = endsTurn(harness, { input, event });
    if (detaches(harness, watching)) return hookAnswer(await io.detach({ input, harnessProcess: harnessToWatch(await io.harnessProcess()) }));
    const given = io.receiverEffects({ watching });
    let served = false;
    const effects = { ...given, serving: () => { served = true; return given.serving(); } };
    try {
      return await received({ member, harness, input, session, argument, event, runStart, atTurnEnd, timeout, effects }, io);
    } catch (error) {
      await toldIfUnheard({ harness, session, error, effects, served });
      throw error;
    }
  },
});

/** Reads, records the turn and runs the receiver, as `RECEIVE` says, answering what it did. */
async function received({ member, harness, input, session, argument, event, runStart, atTurnEnd, timeout, effects }, io) {
  const { port, wakeInterval, timing, deadline } = await io.board({ timeout });
  const turnRecorded = atTurnEnd ? {} : await recordTurnBeside({ board: async () => ({ port, timing }), member, harness, given: { input, session: argument, event }, at: await io.eventTime(), process: await effects.harnessProcess() });
  const reads = harness.armedByEvents ? await readForReceiver({ port, member, harness, input }) : NOTHING_READ;
  if (!runsInBackground(harness, io.env)) return { ...reads, ...turnRecorded, ...NOT_ARMED };
  const outcome = await receive({ port, member, harness, session, runStart, atTurnEnd, timeout: timeLeft(deadline, timing.clock, timeout), interval: wakeInterval, presence: timing.leases.presence, harnessEnd: timing.leases.harnessEnd, receiver: BoardId.fresh(timing.clock), effects });
  return answerFor({ ...reads, ...turnRecorded, ...outcome });
}

/** Tells the receiver's session why it ended by `error`, where whoever started it no longer hears it (`starterHears`, `unheardNotice`). */
async function toldIfUnheard({ harness, session, error, effects, served }) {
  const heard = starterHears({ startedApart: effects.startedApart, served, reading: effects.starterReads() });
  const notice = unheardNotice(harness, { session, error, heard });
  if (notice !== undefined) await effects.run(notice);
}

/**
 * `board-read`: the read door of an event that shows what a session's model was shown, for a harness
 * whose receiver runs on its own, a door the harness runs (`harnessDoor`). Where the harness's row maps that event, as Codex's prompt event starts a turn, it also
 * records the turn event (`recordTurnBeside`), so the event runs no second command; a turn event it
 * cannot record, refused or failed, is reported as `turnFailed` beside what it read, and stops no read.
 */
export const READ = harnessDoor({
  form: '[--timeout <ms>]',
  does: "Marks read, as the member, each message shown in the harness's event on standard input, and records what the event means for the session's turn, where it means anything. It waits until the board's forwarder has recorded each read, or for --timeout milliseconds; a read not recorded by then stays on the board for the forwarder.",
  prints: '{ read, queued, refused }: the ids recorded, those waiting for the forwarder, and { id, refused } for each the board would not mark; with `turnFailed`, saying why, where the turn was not recorded.',
  refuses: { 'outbox-full': REQUEST_REFUSALS['outbox-full'] },
  run: async ({ member, harness, timeout }, io) => {
    const input = await io.readStdin();
    const board = () => io.board({ timeout });
    const turnRecorded = await recordTurnBeside({ board, member, harness, given: { input }, at: await io.eventTime(), process: await io.harnessProcess() });
    return { ...await readWhatWasShown({ port: (await board()).port, member, harness, input, readFile: io.readFile, writeFile: io.writeFile }), ...turnRecorded };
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
  form: '[--session <name>] [--event <name>]',
  does: `Records what the harness's event means for the member: its turn started, goes on or ended, or its harness ended. An event that means none of these records nothing. On ${harnessesWhere(stateDoorReadsEvent)} the event comes on standard input. On ${harnessesWhere(({ eventName }) => eventName.from === 'event')} it names itself and its session there; on ${harnessesWhere(({ eventName }) => eventName.from === 'argument')} --event and --session do.`,
  prints: "The member's state after it, { state, since, means }, as `board state` prints it.",
  refuses: {},
  run: async ({ member, harness, session, event }, io) => {
    const input = stateDoorReadsEvent(harness) ? await io.readStdin() : '';
    const eventName = requireEventName(harness, { input, argument: event });
    await recordTurn({ board: io.board, member, turn: turnOfNamed(harness, eventName, { input, session }), at: await io.eventTime(), process: await io.harnessProcess() });
    await recordHarnessEnd({ board: io.board, member, end: harnessEndOf(harness, eventName, { input, session }), harnessProcess: io.harnessProcess });
    return (await io.port()).memberState(member);
  },
});

/**
 * A door a harness runs in its sessions, `<command> [--as <id>] --harness <name> <form>`: its
 * contract says how it learns its member, and its `run` is given the member (`sessionMember`) and the
 * harness's row (`harnessRow`). A name with no row is refused before anything else; in a session no
 * member's, the door opens no board and answers `NOT_ON_THE_BOARD`. Every answer but a refusal is in
 * its harness's shape (`inHarnessShape`); a refusal exits 1 on every harness, which Codex fails a hook
 * for whatever it printed.
 */
function harnessDoor({ form, does, prints, refuses, run }) {
  return new Command({
    form: `[--as <id>] --harness <name> ${form}`,
    does: `${does} The member is --as, or BOARD_MEMBER where --as is not given.`,
    prints: `${prints} In a session neither names a member of, { onBoard: false, means }, having done nothing. On ${harnessesWhere(({ hook }) => hook.output === 'nothing')}, nothing on standard output. A refusal is its reason on standard error, exit 1, with this contract after it for a bad invocation; --help goes there too.`,
    refuses: { ...DOOR_REFUSALS, ...refuses },
    forHarness: true,
    run: async ({ as, harness: name, ...given }, io) => {
      const harness = harnessRow(name);
      const member = sessionMember({ as, env: io.env });
      return inHarnessShape(harness, member === undefined ? NOT_ON_THE_BOARD : await run({ ...given, member, harness }, io));
    },
  });
}

/**
 * A door's answer as its harness takes a hook's output: unchanged, or with nothing on standard
 * output, whatever the answer carries for it, where the harness's row says its doors print nothing
 * there (`hook.output`), the exit status and standard error kept.
 */
function inHarnessShape(harness, result) {
  if (harness.hook.output === 'value') return result;
  const answer = result instanceof Answer ? result : new Answer(result);
  return new Answer(answer.value, { exitCode: answer.exitCode, stderr: answer.stderr, stdout: '' });
}

const NOTHING_READ = Object.freeze({ read: [], queued: [], refused: [] });

/** What a receiver that arms nothing, where its harness runs none in the background, hands over and why it ends. */
const NOT_ARMED = Object.freeze({ handedOver: [], failed: [], ended: 'not-armed' });

/**
 * The time a receiver has once its read step is done: what is left before the command's deadline,
 * which the board holds from the moment the command opened it, so the read step spends from the
 * same time limit; the `timeout` given, where the board gives no deadline.
 */
function timeLeft(deadline, clock, timeout) {
  return Number.isFinite(deadline) ? Math.max(0, deadline - clock.now()) : timeout;
}

/** Where an exit row's framed text goes in the ended receiver's output. */
const EXIT_STREAMS = {
  stderr: (value, { status, text }) => new Answer(value, { exitCode: status, stderr: text }),
  stdout: (value, { status, text }) => new Answer({ ...value, text }, { exitCode: status }),
  'stdout-alone': (value, { status, text }) => new Answer(value, { exitCode: status, stdout: text }),
};

function answerFor({ exit, ...value }) {
  return exit === undefined ? value : EXIT_STREAMS[exit.stream](value, exit);
}
