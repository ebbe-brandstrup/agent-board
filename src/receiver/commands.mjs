import { Answer } from '../command.mjs';
import { BoardId } from '../ids.mjs';
import { subcommand } from '../subcommands.mjs';
import { harnessRow, receiverReadsEvent, requireEventName, runsInBackground, sessionOf, runStartOf, stateDoorReadsEvent } from './harness-rows.mjs';
import { readForReceiver, readWhatWasShown } from './read-door.mjs';
import { detaches, harnessToWatch, hookAnswer } from './detached.mjs';
import { receive } from './receiver.mjs';
import { starterHears, unheardNotice } from './unheard.mjs';
import { NOT_ON_THE_BOARD, SESSION_MEMBER_HELP, sessionMember } from './session-member.mjs';
import { endsTurn, harnessEndOf, recordHarnessEnd, recordTurn, recordTurnBeside, turnOfNamed } from './state-door.mjs';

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
export const RECEIVE = harnessDoor(
  '[--session <name>] [--session-start <name>] [--event <name>] [--timeout <ms>] [--harness-process <process>]',
  "Records what the session event on standard input means for the session's turn where the harness's row maps it, reporting one it cannot record as turnFailed, and writes read for the messages framed in that event where the harness gives one, then, in a session where the harness runs a receiver in the background, arms the member's receiver for this session, retiring the earlier one, and wakes the session, as the harness's row says, with the unread messages it was not yet handed in its current run: as many as one wake carries, oldest first, saying how many more wait, at most once per the board's wake interval. A message the board holds and cannot read is handed over in its turn as its id and why, so the session can ask its sender for it again. It goes on until a newer receiver is armed, the session ends or the receiver is stopped, and goes on while a local board's forwarder cannot serve the board's record, as where the record is damaged, since it waits on what the board has published: a message posted once the record is put right still wakes the session. At its row's longest wait, where its harness ends it otherwise, a receiver that hands over by exiting renews itself, waking the session with a note that needs no action so that its turn arms the next receiver. A --timeout in milliseconds that comes before that ends the receiver quietly, waking nothing; it counts from when the board is opened, before anything is read, so a read the forwarder has not decided by then is left on the board for the forwarder to record, and the receiver ends without arming. The event's name comes from the event where the harness gives it there, and from --event otherwise, as a pi extension names it; --event given to a harness that names its events in the event is refused bad-invocation. A receiver whose harness's row keeps its run for its harness process, as agy's does, and which cannot read that process, as when it is quitting or was killed, arms nothing and ends with ended harness-process-unknown, so every wake of such a run names the process holding it. A receiver started for an event that ends the session's turn, as pi's agent_settled, records no turn, since the harness's door records the end with board-state and waits for it before it starts the receiver, and arms only where the session has no receiver of its own, as when the session was handed a wake its user took back before it became a turn, and otherwise ends with ended not-needed, arming nothing, so a session whose turn is over keeps a receiver. The session comes from the event where the harness gives it there, and from --session otherwise. A new run of the session starts where the event says so for a harness that gives it there, and where --session-start names a reason that starts one otherwise. In a session where the harness runs no receiver in the background, as Claude Code's print mode (CLAUDE_CODE_ENTRYPOINT=sdk-cli) and any entrypoint other than an interactive session's (cli), it records the turn and writes the reads and then ends, arming nothing, with ended not-armed. Where the harness waits for its hooks to end before the session goes on, as Codex does, the hook starts the receiver apart from itself, giving it the event and --harness-process, the harness process the hook runs under as JSON { host, pid, startedAt }, and ends once that receiver is armed, or answers as it did where it ended first; refused no-harness-process, starting nothing, where the hook cannot read that process. A receiver given --harness-process runs where it is started and ends once that process has. One that fails once its hook no longer reads its answer, because it was armed or because the harness ended the hook first, tells the session why through the harness's hand-over. On a harness that fails a hook whose output holds keys it does not read, as Codex does, the answer is printed as nothing on standard output, its exit status and standard error kept.",
  async ({ member, harness, session: argument, sessionStart, event, timeout, harnessProcess: watching }, io) => {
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
);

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
export const READ = harnessDoor(
  '[--timeout <ms>]',
  "Reads the harness's event that shows what its model was shown on standard input, as the harness's row says, and marks read, as the member, each message framed in it, printing { read, queued, refused }. Each read waits for the board's forwarder to record it, without a limit unless --timeout gives one in milliseconds, counted from when the board is opened: a read the forwarder has not decided by then is printed queued, with its request left on the board for the forwarder to record, and a board not reached by then refuses the command, recording nothing, so its reads are asked for again by the next event that shows them. Where the harness's row maps the event, it also records what the event means for the session's turn, for the session the event names; one it cannot record is printed as turnFailed, saying why, beside what it read.",
  async ({ member, harness, timeout }, io) => {
    const input = await io.readStdin();
    const board = () => io.board({ timeout });
    const turnRecorded = await recordTurnBeside({ board, member, harness, given: { input }, at: await io.eventTime(), process: await io.harnessProcess() });
    return { ...await readWhatWasShown({ port: (await board()).port, member, harness, input, readFile: io.readFile, writeFile: io.writeFile }), ...turnRecorded };
  },
);

/**
 * `board-state`: the state door a harness runs on its turn's events (`harnessDoor`). It records what the event means
 * for the member's record by the harness's row (`turnOfNamed`), nothing for an event the row does
 * not map, records the end of the harness process it runs in where the row names the event as its
 * harness's end (`harnessEndOf`), which a record that names another process leaves as it is, and prints the member's state as `board state` does. The turn is this door's whole work,
 * so a turn event it cannot record is refused, not reported beside it.
 */
export const STATE = harnessDoor(
  '[--session <name>] [--event <name>]',
  "Records what the harness's event means for the turn of the member's session, as the harness's row maps its events: a turn started, an event within the turn, which keeps the turn claimed for the board's turn lease, or the turn ended. An event the row does not map records nothing. Where the row names the event as its harness's end, as Claude Code's SessionEnd for /exit (reason prompt_input_exit) or a closed window or signal (other), it records that the harness process it runs in ended: where the member's record names that process, the member then reads offline on every board that reads the record; a record that names another process is left as it is. The event is read from standard input where the harness gives its events there, its name from the event, and named by --event where the harness gives its events no name, as a pi extension does; the session comes from the event where the harness gives it there, and from --session otherwise. Prints the member's state, since when and what it means, { state, since, means }, as `board state` does. Refused bad-invocation, recording nothing, where the event names itself nowhere the row looks, or a mapped event's session is not where the row says; any refusal exits 1, never the 2 a harness reads as its own signal, with its reason on standard error.",
  async ({ member, harness, session, event }, io) => {
    const input = stateDoorReadsEvent(harness) ? await io.readStdin() : '';
    const eventName = requireEventName(harness, { input, argument: event });
    await recordTurn({ board: io.board, member, turn: turnOfNamed(harness, eventName, { input, session }), at: await io.eventTime(), process: await io.harnessProcess() });
    await recordHarnessEnd({ board: io.board, member, end: harnessEndOf(harness, eventName, { input, session }), harnessProcess: io.harnessProcess });
    return (await io.port()).memberState(member);
  },
);

/**
 * A door a harness runs in its sessions, `<command> [--as <id>] --harness <name> <form>`: its help
 * opens with how it learns its member, and its `run` is given the member (`sessionMember`) and the
 * harness's row (`harnessRow`). A name with no row is refused before anything else; in a session no
 * member's, the door opens no board and answers `NOT_ON_THE_BOARD`. Every answer but a refusal is in
 * its harness's shape (`inHarnessShape`); a refusal exits 1 on every harness, which Codex fails a hook
 * for whatever it printed.
 */
function harnessDoor(form, does, run) {
  return subcommand(`[--as <id>] --harness <name>${form === '' ? '' : ` ${form}`}`, `${SESSION_MEMBER_HELP} ${does}`, async ({ as, harness: name, ...given }, io) => {
    const harness = harnessRow(name);
    const member = sessionMember({ as, env: io.env });
    return inHarnessShape(harness, member === undefined ? NOT_ON_THE_BOARD : await run({ ...given, member, harness }, io));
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
