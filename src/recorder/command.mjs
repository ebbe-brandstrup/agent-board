import { Command } from '../contract.mjs';
import { BOARD_REFUSALS } from '../subcommands.mjs';
import { otlpSender, otlpTarget } from './otlp.mjs';
import { recordBoard } from './recording.mjs';
import { viewFileOf } from './view-file.mjs';

/**
 * `board-recorder`: the board's recorder, a member that reads every record the board gives it into
 * a SQLite view, and sends a span of each message and of each fact to a trace receiver where
 * `BOARD_OTLP_ENDPOINT` names one, as `recordBoard` says. The view is the file `--view` names, and on the local board
 * `board.sqlite` beside the board's folder where it names none; a NATS board has no folder, so
 * there `--view` is needed.
 */
export const RECORD = new Command({
  form: '--as <id> [--view <name>] [--watch <ms>]',
  does: "Copies every message and fact the board gives the member <id> into the SQLite file --view: a row for each, a message's row holding its place in the order the board took the messages in. On a local board --view may be left out, and the file is board.sqlite beside the board's folder. Run again, it goes on from where the file got to. Without --watch it makes one pass and ends; with it, a pass every --watch milliseconds until SIGTERM or SIGINT. Where BOARD_OTLP_ENDPOINT names an OTLP/HTTP trace receiver, it also sends a span of each there, with PHOENIX_API_KEY as its key where that is set.",
  prints: '{ recording, view } first, then { pass: { recorded, sent } }: one for the one pass, or with --watch one for each pass that recorded or sent something, and last { stopped }. { unreadable: { message, why } }, once each, for a message of which the board holds something it cannot read, and { spans: { failed } } where the trace receiver did not take the spans.',
  refuses: {
    ...BOARD_REFUSALS,
    'may-post': 'the grants let the member post, and a recorder is a member that only reads',
    'bad-view': "the file is no recorder's view, is another board's, was read from this board before an older copy of it was put back, or was made by another build; `why` says what to do",
    'bad-invocation': 'an argument is missing, malformed or not one the command takes, or a NATS board is given no --view',
  },
  run: async ({ as, view, watch }, io) => {
    const signal = io.stopSignal?.();
    const board = await io.board({ signal });
    const file = viewFileOf({ named: view, board: board.view, cwdOf: () => process.cwd() });
    const target = otlpTarget(io.env ?? {});
    const send = target === undefined ? undefined : otlpSender(target, { clock: board.timing.clock, lease: board.timing.leases.send });
    return recordBoard({ port: board.port, member: as, file, where: board.where, send, watch, emit: io.emit, signal, clock: board.timing.clock });
  },
});
