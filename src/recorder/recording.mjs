import { BoardId } from '../ids.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { sleptUnlessStopped } from '../watch.mjs';
import { rowsOf } from './rows.mjs';
import { spansOf } from './spans.mjs';
import { openView } from './view.mjs';

/** The most spans one request to the trace receiver carries. */
const SPANS_PER_SEND = 100;

/**
 * Runs the board's recorder: a member that reads every record the board gives it, from the
 * board's start, into its view, and posts nothing. A pass reads the board through the port from
 * where the view got to until the board gives nothing more, applies the rows the records make, and,
 * where there is a trace receiver, sends the spans of the messages new to the view.
 *
 * Without `watch` it makes one pass; with it, a pass every `watch` milliseconds until `signal`
 * aborts, saying each pass that recorded or sent something, and saying a pass the board could not
 * be reached for, `no-board`, and going on with the next. A send that fails is said, and its spans
 * wait in the view for the next pass.
 *
 * @param {object} input
 * @param {import('../adapter.mjs').BoardPort} input.port
 * @param {import('../member-id.mjs').MemberId} input.member the recorder's member
 * @param {string} input.file the view's file
 * @param {string} input.where the board, as its first and last lines name it
 * @param {(body: object) => Promise<void>} [input.send] sends one OTLP request of spans; none
 *   where there is no trace receiver, and then the spans wait in the view until a recorder has one
 * @param {number} [input.watch]
 * @param {(line: object) => void} input.emit
 * @param {AbortSignal} [input.signal]
 * @returns {Promise<{ pass: { recorded: number, sent: number } } | { stopped: string }>}
 * @throws {BoardRefusal} `may-post` where the board takes a post from the member; `bad-view` for a
 *   file that is not a view, or a view holding a message, or one from a source, the board does not
 *   give the member; and
 *   every refusal of a pass but `no-board` while watching
 */
export async function recordBoard({ port, member, file, where, send, watch, emit, signal }) {
  if (await port.mayPost(member)) {
    throw new BoardRefusal('may-post', `${member} may post on the board, and a recorder posts nothing; give it a grants entry that only reads`);
  }
  const view = openView(file);
  try {
    await refuseUnlessTheBoardsView({ port, member, view, file });
    emit({ recording: where, view: file });
    for (;;) {
      const line = await passUnlessUnreachable({ port, member, view, send, emit, watching: watch !== undefined });
      if (watch === undefined) return line;
      if (line !== undefined && (line.pass.recorded > 0 || line.pass.sent > 0)) emit(line);
      if (!(await sleptUnlessStopped(watch, signal))) return { stopped: where };
    }
  } finally {
    view.close();
  }
}

/**
 * A view holds only what the board gives the member, so its newest message must be one the board
 * shows it; one that is not is another board's view, an earlier board's at the same place, or one
 * holding a member the recorder may no longer read.
 */
async function refuseUnlessTheBoardsView({ port, member, view, file }) {
  const newest = view.newestMessage();
  if (newest === undefined) return;
  try {
    await port.show(member, BoardId.parse(newest));
  } catch (error) {
    if (!(error instanceof BoardRefusal && error.code === 'unknown-message')) throw error;
    throw new BoardRefusal('bad-view', `the view ${file} holds the message ${newest}, which the board does not give ${member}: it is another board's view, or holds what the board no longer gives; remove it, and the recorder makes it again from the board`);
  }
}

async function passUnlessUnreachable(context) {
  try {
    return await pass(context);
  } catch (error) {
    if (!(context.watching && error instanceof BoardRefusal && error.code === 'no-board')) throw error;
    context.emit({ refused: error.code, why: error.message });
    return undefined;
  }
}

async function pass({ port, member, view, send, emit }) {
  const recorded = await recordedFromBoard(port, member, view);
  const sent = send === undefined ? 0 : await sendQueuedSpans(view, send, emit);
  return { pass: { recorded, sent } };
}

async function recordedFromBoard(port, member, view) {
  let recorded = 0;
  for (;;) {
    const { records, position } = await recordsAfter(port, member, view);
    if (records.length === 0) return recorded;
    recorded += view.apply(rowsOf(records), position);
  }
}

/** A position the board refuses is the view's: it holds what the board no longer gives the member. */
async function recordsAfter(port, member, view) {
  try {
    return await port.records(member, { after: view.position() });
  } catch (error) {
    if (!(error instanceof BoardRefusal && error.code === 'bad-position')) throw error;
    throw new BoardRefusal('bad-view', `the view ${view.file} holds what the board no longer gives ${member} (${error.message}); remove it, and the recorder makes it again from the board`);
  }
}

async function sendQueuedSpans(view, send, emit) {
  let sent = 0;
  for (let rows = view.unsent(SPANS_PER_SEND); rows.length > 0; rows = view.unsent(SPANS_PER_SEND)) {
    try {
      await send(spansOf(rows));
    } catch (error) {
      emit({ spans: { failed: error.message } });
      return sent;
    }
    view.sent(rows.map(({ id }) => id));
    sent += rows.length;
  }
  return sent;
}
