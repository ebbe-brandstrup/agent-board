import { Answer } from '../command.mjs';
import { BoardId } from '../ids.mjs';
import { subcommand } from '../subcommands.mjs';
import { harnessRow, sessionOf, startsRun } from './harness-rows.mjs';
import { readForReceiver, readFromPrompt } from './read-door.mjs';
import { receive } from './receiver.mjs';

/**
 * `board-receive`: one receiver of a member's session. It learns its session where its harness's
 * row says, from the event on standard input or from `--session`, and does not start without one;
 * it learns whether it starts a new run of the session the same way, from the event or `--session-start`.
 * Where its harness arms receivers from the session's events, it first writes read for each
 * message framed in the event's prompt; it arms whatever that read step did, reporting a failure as
 * `readFailed`. It wakes the session as `receive` says, at most once per the board's configured wake
 * interval. It prints one JSON value when it ends, `{ read, queued, refused, readFailed?,
 * handedOver, failed, ended }`, the first four as `readForReceiver` answers. A row that hands over
 * by exiting exits with that row's status and puts the wake's text, or the note that renews the
 * receiver, where the row says: on standard error, or as `text` in the printed value.
 */
export const RECEIVE = subcommand(
  '--as <id> --harness <name> [--session <name>] [--session-start <name>] [--timeout <ms>]',
  "Writes read for the messages framed in the session event on standard input where the harness gives one, then arms the member <id>'s receiver for this session, retiring the earlier one, and wakes the session, as the harness's row says, with the unread messages it was not yet handed in its current run: as many as one wake carries, oldest first, saying how many more wait, at most once per the board's wake interval. A message the board holds and cannot read is handed over in its turn as its id and why, so the session can ask its sender for it again. It goes on until a newer receiver is armed, the session ends or the receiver is stopped, and goes on while a local board's forwarder cannot serve the board's record, as where the record is damaged, since it waits on what the board has published: a message posted once the record is put right still wakes the session. At its row's longest wait, where its harness ends it otherwise, a receiver that hands over by exiting renews itself, waking the session with a note that needs no action so that its turn arms the next receiver. A --timeout in milliseconds that comes before that ends the receiver quietly, waking nothing; it counts from when the board is opened, before anything is read, so a read the forwarder has not decided by then is left on the board for the forwarder to record, and the receiver ends without arming. The session comes from the event where the harness gives it there, and from --session otherwise. A new run of the session starts where the event says so for a harness that gives it there, and where --session-start names a reason that starts one otherwise.",
  async ({ as, harness: name, session: argument, sessionStart, timeout }, io) => {
    const harness = harnessRow(name);
    const input = harness.armedByEvents ? await io.readStdin() : '';
    const session = sessionOf(harness, { input, argument });
    const newRun = startsRun(harness, { input, sessionStart });
    const { port, wakeInterval, timing, deadline } = await io.board({ timeout });
    const reads = harness.armedByEvents ? await readForReceiver({ port, member: as, harness, input }) : NOTHING_READ;
    const outcome = await receive({ port, member: as, harness, session, newRun, timeout: timeLeft(deadline, timing.clock, timeout), interval: wakeInterval, presence: timing.leases.presence, receiver: BoardId.fresh(timing.clock), effects: io.receiverEffects() });
    return answerFor({ ...reads, ...outcome });
  },
);

/** `board-read`: the read door of a session's prompt-side event, for a harness whose receiver runs on its own. */
export const READ = subcommand(
  '--as <id> --harness <name>',
  "Reads the harness's prompt-side event on standard input and marks read, as <id>, each message framed in the prompt's text.",
  async ({ as, harness: name }, io) => {
    const harness = harnessRow(name);
    return readFromPrompt({ port: await io.port(), member: as, harness, input: await io.readStdin(), readFile: io.readFile });
  },
);

const NOTHING_READ = Object.freeze({ read: [], queued: [], refused: [] });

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
