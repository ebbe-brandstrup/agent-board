import { BoardRefusal } from './refusal.mjs';
import { requireWithinLimit } from './text-limit.mjs';

/**
 * The board port: the operations every adapter provides, in the board's own terms. Member
 * arguments are `MemberId` values; message ids are text.
 *
 * A message is settled two ways, for two kinds of consumer. A consumer that listens settles what
 * it takes by acknowledging it (`take`). A member's receiver settles nothing: a message is settled
 * for its member by its read, which only the session's own prompt-side event writes. A receiver
 * records each hand-over by its session and message before making it (`recordHandOver`), and never
 * takes a message already handed to its session's current run (`nextUnread`). A run is the session
 * as one holder keeps it, such as one process of its harness, and a new run starts with none of the
 * earlier runs' hand-overs (`startRun`), since what was handed into a holder that has ended may have
 * ended with it. So a message is handed to each run of the member's sessions at most once, apart from a run's
 * start, which is not ordered against the run's other receivers, to the member's sessions at
 * least once until it is read, and read once. Whether a run is handed a message again
 * never depends on its read being recorded.
 *
 * - `post({ from, to, text, replyTo? })` resolves to `{ id, thread }` once the board has stored
 *   the post and its delivered fact; refuses a post the grants do not allow, and `unknown-parent` a
 *   reply to a message the sender may not read, as to one the board does not hold. Once its request
 *   may have been written, a post whose decision is not seen, by the bound or because waiting
 *   failed, is refused `no-board` with its `id`: the request may be on the board, where the
 *   forwarder delivers or refuses it, so a caller follows it with `facts` rather than posting again.
 * - `take(member, { timeout? })` resolves to the member's next message not yet acknowledged, as
 *   `{ message: { id, from, thread, text }, ack() }`, waiting at most `timeout` milliseconds where
 *   given; `undefined` when the wait ends with none. Until `ack()` resolves, no later message is
 *   taken, and the same message is taken again: at once on the local board, and on NATS once its
 *   acknowledgement wait has passed.
 * - `nextUnread(member, { session, timeout? })` resolves to the oldest message to the member whose
 *   read the board does not hold and that was not handed to the current run of `session`, a `SessionId`, as
 *   `{ id, from, thread, text }`, waiting at most `timeout` milliseconds where given; `undefined`
 *   when the wait ends with none. Acknowledgements do not count: only a read settles a message here.
 * - `startRun(member, session)` resolves once a new run of the member's `session` has started: no
 *   hand-over to the session is recorded any more, so `nextUnread` for it gives again each message
 *   whose read the board does not hold. Other sessions' records are left as they are.
 * - `recordHandOver(member, session, id)` resolves to `true` once it has recorded that the message
 *   `id` is handed to the member's `session`, and to `false` where that was recorded already, so of
 *   receivers recording the same hand-over at once exactly one is answered `true`. The record is
 *   written once, by the member alone, and goes once the board holds the message's read or a new
 *   run of the session starts.
 * - `markRead(id, reader)` resolves to `{ recorded: true }` once the board holds a read of the
 *   message, or to `{ recorded: false }` once the board has the reader's request for it and will
 *   record it later, as when it cannot record anything now; refuses `unknown-message` for a message
 *   the board does not hold or the reader may not read, the one answer for both, and `not-granted`
 *   for a reader that may read it and is not its recipient, whether or not it can record anything
 *   now. A second read changes nothing.
 * - `heartbeat(member, ttl)` resolves to `{ until }`, the time the member is present until.
 * - `facts(reader, id)` resolves to `{ delivered?, read?, answered? }`, and to `{}` for a message
 *   the board does not hold and for one the reader may not read, the same answer for both.
 * - `present(member)` resolves to whether the member's heartbeat has not lapsed.
 * - `posts(reader, from)` resolves to the posts `from` sent, oldest first; refuses a reader not
 *   granted the traffic of `from`.
 * - `show(reader, id)` resolves to the post `id` whole; refuses `unknown-message` for a message the
 *   board does not hold and for one the reader may not read (neither its recipient nor granted its
 *   sender's traffic), the same answer for both, so a reader cannot tell them apart.
 * - `armReceiver(member, receiver)` resolves once `receiver`, a board id the receiver gives itself,
 *   is the member's armed receiver. Of receivers armed one after another, the last is armed; of
 *   receivers armed at once, exactly one is, and it is armed for every reader after. Only the
 *   member arms its own receivers: the local board takes an armed receiver only from a state folder
 *   that is the member's, and the networked board only from the member's credential.
 * - `armedReceiver(member)` resolves to the board id of the member's armed receiver, or undefined
 *   where none was ever armed; refuses `not-granted` where what names it was not written by the
 *   member. It answers the same after that receiver has ended, so a receiver armed earlier never
 *   takes the member back.
 *
 * @typedef {{ post: Function, take: Function, nextUnread: Function, startRun: Function, recordHandOver: Function, markRead: Function,
 *   heartbeat: Function, facts: Function, present: Function, posts: Function, show: Function,
 *   armReceiver: Function, armedReceiver: Function }} BoardPort
 */
export const PORT_OPERATIONS = Object.freeze(['post', 'take', 'nextUnread', 'startRun', 'recordHandOver', 'markRead', 'heartbeat', 'facts', 'present', 'posts', 'show', 'armReceiver', 'armedReceiver']);

/**
 * @param {object} implementation an adapter's operations
 * @returns {Readonly<BoardPort>} the operations alone, frozen
 * @throws {TypeError} for an implementation missing one of `PORT_OPERATIONS`
 */
export function asPort(implementation) {
  const missing = PORT_OPERATIONS.filter((name) => typeof implementation[name] !== 'function');
  if (missing.length > 0) throw new TypeError(`a board port needs ${missing.join(', ')}`);
  return Object.freeze(Object.fromEntries(PORT_OPERATIONS.map((name) => [name, implementation[name]])));
}

/**
 * Posts a message through any port, refusing before the port is reached what no adapter takes.
 *
 * @param {BoardPort} port
 * @param {{ from: MemberId, to: MemberId, text: string, replyTo?: string, requireListener?: boolean }} message
 * @returns {Promise<{ id: string, thread: string }>}
 * @throws {BoardRefusal} `too-large` for a text over the limit; `no-listener` when a listener is
 *   required and the recipient is not present; any refusal of the port's `post`
 */
export async function postMessage(port, { from, to, text, replyTo, requireListener }) {
  requireWithinLimit(text);
  if (requireListener && !(await port.present(to))) throw new BoardRefusal('no-listener', `${to} is not present to listen`);
  return port.post({ from, to, text, replyTo });
}

/**
 * Takes a member's next message and acknowledges it at once, for a caller that has nothing to hand
 * it over to besides its own output.
 *
 * @param {BoardPort} port
 * @param {MemberId} member
 * @param {{ timeout?: number }} wait
 * @returns {Promise<{ id: string, from: MemberId, thread: string, text: string } | { none: true }>}
 */
export async function listenOnce(port, member, wait) {
  const taken = await port.take(member, wait);
  if (taken === undefined) return { none: true };
  await taken.ack();
  return taken.message;
}
