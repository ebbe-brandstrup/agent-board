import { subcommand } from '../subcommands.mjs';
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
export const RECORD = subcommand(
  '--as <id> [--view <name>] [--watch <ms>]',
  "Reads every record the board gives the member <id>, from the board's start, into the SQLite view --view (on the local board, board.sqlite beside the board's folder where none is named): one row per message and per fact, a message's row holding its place in the order the board took its messages in, by which a thread reads back in order. Where BOARD_OTLP_ENDPOINT names an OTLP/HTTP trace receiver, it also sends one span per message there, its thread as gen_ai.conversation.id, and one per fact whose message the view holds, a child of its message's span named for the fact's kind (a fact of a message that makes no row has no span), with PHOENIX_API_KEY as its key where set. A pass's sent counts both. It prints { \"recording\", \"view\" } first; without --watch it makes one pass and prints what it recorded and sent; with --watch it makes a pass every <ms>, printing a line for each that recorded or sent something, until SIGTERM or SIGINT stops it. A message of which the board holds something it cannot read is printed once, { \"unreadable\": { \"message\", \"why\" } }, and what cannot be read makes no row; everything else is recorded. It refuses a member the board lets post (may-post), a view holding what the board does not give the member, and a view of another form than this recorder writes (bad-view): remove that file, and the recorder makes it again from the board.",
  async ({ as, view, watch }, io) => {
    const board = await io.board();
    const file = viewFileOf({ named: view, board: board.view, cwd: process.cwd() });
    const target = otlpTarget(io.env ?? {});
    const send = target === undefined ? undefined : otlpSender(target, { clock: board.timing.clock, lease: board.timing.leases.send });
    return recordBoard({ port: board.port, member: as, file, where: board.where, send, watch, emit: io.emit, signal: io.stopSignal?.(), clock: board.timing.clock });
  },
);
