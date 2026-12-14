import { answeredWalk } from '../walk.mjs';
import { ASKS, RECEIVER_WALK, receiverWalk } from './receiver-walk.mjs';

/**
 * Runs one receiver of a member's session on a board: its walk (`receiverWalk`), which holds every
 * rule of the receiver, with each ask answered by the board's port as the member, or by the
 * receiver's process.
 *
 * @param {object} input
 * @param {import('../adapter.mjs').BoardPort} input.port
 * @param {MemberId} input.member
 * @param {object} input.harness the harness's row
 * @param {SessionId} input.session the harness's session, whose run each wake hands messages to
 * @param {boolean} [input.newRun] whether this receiver starts a new run of its session
 * @param {number} [input.timeout] milliseconds after which the receiver ends, where that comes
 *   before its row's `longestWait`
 * @param {number} input.presence the board's presence lease: the milliseconds each heartbeat keeps the member present
 * @param {number} input.interval the board's wake interval: the fewest milliseconds between two
 *   wakes, above 0, as the board's configuration holds it
 * @param {BoardId} input.receiver this receiver's own id
 * @param {object} input.effects what the receiver learns from, and does in, its process:
 *   `now()` in milliseconds, `sleep(ms)`, `sessionEnded()`, `stopped()`, and `run(argv)` resolving to
 *   `{ status }`, 0 where the command succeeded
 * @returns {Promise<{ handedOver: string[], failed: { id: string, status: unknown }[], ended: string,
 *   exit?: { stream: string, status: number, text: string } }>} the walk's result
 * @throws {BoardRefusal} what the walk throws: `bad-record`, before arming, for a session that is
 *   not a `SessionId`; any refusal of the port, a failure to commit a wake included, which makes no hand-over
 */
export function receive({ port, member, harness, session, newRun, timeout, interval, presence, receiver, effects }) {
  return answeredWalk(receiverWalk({ member, harness, session, newRun, timeout, interval, presence, receiver }), {
    [ASKS.process]: () => ({ stopped: effects.stopped(), sessionEnded: effects.sessionEnded() }),
    [ASKS.time]: () => effects.now(),
    [ASKS.arm]: (ask) => port.armReceiver(member, ask.receiver),
    [ASKS.armed]: () => port.armedReceiver(member),
    [ASKS.startRun]: (ask) => port.startRun(member, ask.session),
    [ASKS.lastWake]: () => port.lastWake(member),
    [ASKS.heartbeat]: ({ lease }) => port.heartbeat(member, lease),
    [ASKS.wait]: ({ ms }) => effects.sleep(ms),
    [ASKS.next]: ({ session: run, timeout: wait, except }) => port.nextUnread(member, { session: run, timeout: wait, except }),
    [ASKS.count]: (ask) => port.unreadCount(member, ask.session),
    [ASKS.commit]: ({ session: run, ids, at, follows }) => port.commitWake(member, { session: run, ids, at, follows }),
    [ASKS.facts]: ({ reader, id }) => port.facts(reader, id),
    [ASKS.run]: ({ argv }) => effects.run(argv),
  }, RECEIVER_WALK);
}
