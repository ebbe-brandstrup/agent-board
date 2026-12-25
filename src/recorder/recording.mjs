import { BoardId } from '../ids.mjs';
import { answeredWalk } from '../walk.mjs';
import { sleptUnlessStopped } from '../watch.mjs';
import { ASKS, recorderWalk } from './recorder-walk.mjs';
import { openView } from './view.mjs';

/**
 * Runs the board's recorder, as `recorderWalk` decides it, over the board's port, its view and its
 * trace receiver: a member that reads every record the board gives it, from the board's start, into
 * its view, and posts nothing. A pass reads the board through the port from where the view got to
 * until the board gives nothing more, applies the rows the records make, and, where there is a trace
 * receiver, sends the spans of the messages and facts new to the view.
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
 * @param {import('../system-clock.mjs').Clock} input.clock the clock the view's waits for another
 *   connection holding it are made on
 * @returns {Promise<{ pass: { recorded: number, sent: number } } | { stopped: string }>}
 * @throws {BoardRefusal} `may-post` where the board takes a post from the member; `bad-view` for a
 *   file that is not a view, another board's view, or a view of another form than this recorder
 *   writes; and
 *   every refusal of a pass but `no-board` while watching. The abort of `signal` ending a wait once
 *   the view is open is a stop, not a failure.
 */
export async function recordBoard({ port, member, file, where, send, watch, emit, signal, clock }) {
  const opened = {};
  try {
    return await answeredWalk(recorderWalk({ member, where, file, watching: watch !== undefined, sending: send !== undefined }), {
      [ASKS.mayPost]: () => port.mayPost(member),
      [ASKS.open]: async () => { opened.view = await openView(file, { clock, signal }); },
      [ASKS.newest]: () => opened.view.newestOfEachSender(),
      [ASKS.show]: ({ id }) => port.show(member, BoardId.parse(id)),
      [ASKS.say]: ({ line }) => emit(line),
      [ASKS.position]: () => opened.view.position(),
      [ASKS.records]: ({ after }) => port.records(member, { after }),
      [ASKS.apply]: ({ rows, position }) => opened.view.apply(rows, position),
      [ASKS.unsent]: ({ most }) => opened.view.unsent(most),
      [ASKS.send]: ({ body }) => send(body),
      [ASKS.sent]: ({ ids }) => opened.view.sent(ids),
      [ASKS.sleep]: () => sleptUnlessStopped(watch, signal, clock),
    }, "the recorder's walk");
  } catch (error) {
    if (opened.view !== undefined && signal?.aborted && error?.name === 'AbortError') return { stopped: where };
    throw error;
  } finally {
    opened.view?.close();
  }
}
