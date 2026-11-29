import { BoardRefusal } from './refusal.mjs';
import { requireWithinLimit } from './text-limit.mjs';

/**
 * The board port: the operations every adapter provides, in the board's own terms. Member
 * arguments are `MemberId` values; message ids are text.
 *
 * - `post({ from, to, text, replyTo? })` resolves to `{ id, thread }` once the board has stored
 *   the post and its delivered fact; refuses a post the grants do not allow.
 * - `take(member, { timeout? })` resolves to the member's next message not yet acknowledged, as
 *   `{ message: { id, from, thread, text }, ack() }`, waiting at most `timeout` milliseconds where
 *   given; `undefined` when the wait ends with none. Until `ack()` resolves, the same message is
 *   taken again.
 * - `markRead(id, reader)` resolves once the board holds a read of the message; refuses a reader
 *   that is not its recipient. A second read changes nothing.
 * - `heartbeat(member, ttl)` resolves to `{ until }`, the time the member is present until.
 * - `facts(id)` resolves to `{ delivered?, read?, answered? }`.
 * - `present(member)` resolves to whether the member's heartbeat has not lapsed.
 * - `posts(reader, from)` resolves to the posts `from` sent, oldest first; refuses a reader not
 *   granted the traffic of `from`.
 *
 * @typedef {{ post: Function, take: Function, markRead: Function, heartbeat: Function,
 *   facts: Function, present: Function, posts: Function }} BoardPort
 */
export const PORT_OPERATIONS = Object.freeze(['post', 'take', 'markRead', 'heartbeat', 'facts', 'present', 'posts']);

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
