import { BoardRefusal, isOfOneMessage } from '../refusal.mjs';
import { isStandIn } from '../unreadable.mjs';
import { rowsOf } from './rows.mjs';
import { spansOf } from './spans.mjs';

/** The kinds of ask a recorder's walk makes, each answered as `recorderWalk` says. */
export const ASKS = Object.freeze({
  mayPost: 'may-post', open: 'open', newest: 'newest', show: 'show', say: 'say', position: 'position',
  records: 'records', apply: 'apply', unsent: 'unsent', send: 'send', sent: 'sent', sleep: 'sleep',
});

/** The most spans one request to the trace receiver carries. */
export const SPANS_PER_SEND = 100;

/**
 * The rule of the board's recorder, a member that reads every record the board gives it, from the
 * board's start, into its view, and posts nothing, as the asks it makes of the board, the view, the
 * trace receiver and the time.
 *
 * It refuses a member the board lets post, before the view is opened. It refuses a view that holds
 * messages and none of whose senders' newest message the board shows the member: another board's
 * view, or an earlier board's at the same place. Asking for one per sender, not only the newest of
 * all, keeps a view whose newest messages are from a member the recorder no longer reads. Both are
 * refused before any record is read. It then says where it records.
 *
 * A pass reads the board from the view's position, asked once a pass, and then from the position
 * each read gave, until the board gives nothing more or a position the pass already had, applying
 * the rows each read's records make with the position given with them. What the board gives as
 * unreadable makes no row: its message is said, once however much of it cannot be read, and the
 * position moves on past it, so it holds back no record. Where there is a trace
 * receiver, it then sends the spans the view holds queued, oldest first, at most `SPANS_PER_SEND`
 * to a request, marking a request's spans sent once it went through, until the view gives none or
 * gives again a span the pass tried to send. A send that fails is said, and its spans and every
 * later one stay queued for the next pass. A position the board refuses is the view's, refused as
 * `bad-view`.
 *
 * Not watching, it makes one pass. Watching, it makes a pass after each wait until a wait is
 * stopped, saying each pass that recorded or sent something, and saying a pass the board could not
 * be reached for, `no-board`, and going on with the next.
 *
 * Each yielded ask is answered by the value passed back to `next`; an answer that fails is thrown
 * into the walk:
 * - `{ ask: ASKS.mayPost }`: whether the board takes a post from the member.
 * - `{ ask: ASKS.open }`: nothing, once the view is open.
 * - `{ ask: ASKS.newest }`: the id of each sender's newest message in the view, newest first.
 * - `{ ask: ASKS.show, id }`: anything, once the board has shown the member that message; the
 *   board's refusal otherwise.
 * - `{ ask: ASKS.say, line }`: nothing, once the line is said.
 * - `{ ask: ASKS.position }`: the view's position, undefined for a view that has none yet; asked once a pass.
 * - `{ ask: ASKS.records, after }`: `{ records, position }`, the board's records after `after`.
 * - `{ ask: ASKS.apply, rows, position }`: how many of the rows were new to the view.
 * - `{ ask: ASKS.unsent, most }`: the rows of the messages and facts queued for their spans, oldest first,
 *   at most `most`, each with its span's id as `id`.
 * - `{ ask: ASKS.send, body }`: nothing, once the trace receiver took the OTLP request `body`.
 * - `{ ask: ASKS.sent, ids }`: nothing, once the spans of those ids, messages' and facts', are no longer queued.
 * - `{ ask: ASKS.sleep }`: whether the wait before the next pass ran to its end, rather than being stopped.
 *
 * @param {{ member: import('../member-id.mjs').MemberId, where: string, file: string, watching: boolean, sending: boolean }} input
 *   the recorder's member; the board and the view's file, as its lines name them; whether it watches;
 *   and whether there is a trace receiver
 * @returns {Generator<object, { pass: { recorded: number, sent: number } } | { stopped: string }, unknown>}
 *   whose result is what its one pass did, `sent` counting the spans of messages and of facts, or, watching, `{ stopped: where }`
 * @throws {BoardRefusal} `may-post`; `bad-view`; and every refusal of a pass but `no-board` while watching
 */
export function* recorderWalk({ member, where, file, watching, sending }) {
  if (yield { ask: ASKS.mayPost }) {
    throw new BoardRefusal('may-post', `${member} may post on the board, and a recorder posts nothing; give it a grants entry that only reads`);
  }
  yield { ask: ASKS.open };
  yield* refuseUnlessTheBoardsView({ member, file });
  yield { ask: ASKS.say, line: { recording: where, view: file } };
  const said = new Set();
  for (;;) {
    const line = yield* passUnlessUnreachable({ member, file, watching, sending, said });
    if (!watching) return line;
    if (line !== undefined && (line.pass.recorded > 0 || line.pass.sent > 0)) yield { ask: ASKS.say, line };
    if (!(yield { ask: ASKS.sleep })) return { stopped: where };
  }
}

function* refuseUnlessTheBoardsView({ member, file }) {
  const newest = yield { ask: ASKS.newest };
  for (const id of newest) {
    if (yield* isShown(id)) return;
  }
  if (newest.length > 0) {
    throw new BoardRefusal('bad-view', `the view ${file} holds messages the board does not give ${member}, such as ${newest[0]}: it is another board's view; name another file, or remove it and the recorder makes it again from the board`);
  }
}

/** Whether the board shows the member the message, which it does too where it says it holds the message and cannot read it. */
function* isShown(id) {
  try {
    yield { ask: ASKS.show, id };
    return true;
  } catch (error) {
    if (error instanceof BoardRefusal && error.code === 'bad-record' && isOfOneMessage(error)) return true;
    if (!(error instanceof BoardRefusal && error.code === 'unknown-message')) throw error;
    return false;
  }
}

function* passUnlessUnreachable(context) {
  try {
    return yield* pass(context);
  } catch (error) {
    if (!(context.watching && error instanceof BoardRefusal && error.code === 'no-board')) throw error;
    yield { ask: ASKS.say, line: { refused: error.code, why: error.message } };
    return undefined;
  }
}

function* pass({ member, file, sending, said }) {
  const recorded = yield* recordedFromBoard({ member, file, said });
  const sent = sending ? yield* sentFromQueue() : 0;
  return { pass: { recorded, sent } };
}

/**
 * Reads the board from the view's position, asked once, and then from the position each read gave,
 * until a read gives nothing, or gives a position this pass already had: the loop ends with the
 * board's records, whatever the view answers and whether or not the board reads on from `after`.
 */
function* recordedFromBoard({ member, file, said }) {
  let recorded = 0;
  let after = yield { ask: ASKS.position };
  const had = new Set([after]);
  for (;;) {
    const { records, position } = yield* recordsAfter({ member, file, after });
    if (records.length === 0 || had.has(position)) return recorded;
    had.add(position);
    yield* unreadableSaid(records.filter(isStandIn), said);
    recorded += yield { ask: ASKS.apply, rows: rowsOf(records.filter((record) => !isStandIn(record))), position };
    after = position;
  }
}

/** Says each message the board could not read, once a run. */
function* unreadableSaid(standIns, said) {
  for (const { id, unreadable } of standIns) {
    if (said.has(id.toString())) continue;
    said.add(id.toString());
    yield { ask: ASKS.say, line: { unreadable: { message: id.toString(), why: unreadable } } };
  }
}

function* recordsAfter({ member, file, after }) {
  try {
    return yield { ask: ASKS.records, after };
  } catch (error) {
    if (!(error instanceof BoardRefusal && error.code === 'bad-position')) throw error;
    throw new BoardRefusal('bad-view', `the view ${file} holds a position this board does not give ${member} (${error.message}); remove it, and the recorder makes it again from the board`);
  }
}

/**
 * Sends the view's queued spans, a page at a time, until the view gives none, or gives again a span
 * this pass tried to send: the loop ends with the view's queue, whatever the view's `sent` answer
 * did and whatever a failed send leaves.
 */
function* sentFromQueue() {
  const tried = new Set();
  let sent = 0;
  for (;;) {
    const rows = yield { ask: ASKS.unsent, most: SPANS_PER_SEND };
    if (rows.length === 0 || rows.some(({ id }) => tried.has(id))) return sent;
    for (const { id } of rows) tried.add(id);
    try {
      yield { ask: ASKS.send, body: spansOf(rows) };
    } catch (error) {
      yield { ask: ASKS.say, line: { spans: { failed: error.message } } };
      return sent;
    }
    yield { ask: ASKS.sent, ids: rows.map(({ id }) => id) };
    sent += rows.length;
  }
}
