import { answeredWalk } from '../walk.mjs';
import { ASKS, RECEIVER_WALK, receiverWalk } from './receiver-walk.mjs';

/**
 * Runs one receiver of a member's session on a board: its walk (`receiverWalk`), which holds every
 * rule of the receiver, with each ask answered as `receiverAnswers` answers it.
 *
 * @param {object} input
 * @param {import('../adapter.mjs').BoardPort} input.port
 * @param {MemberId} input.member
 * @param {object} input.harness the harness's row
 * @param {SessionId} input.session the harness's session, whose run each wake hands messages to
 * @param {boolean} [input.newRun] whether this receiver starts a new run of its session
 * @param {boolean} [input.atTurnEnd] whether it is started for its session's turn end, as `receiverWalk` takes it
 * @param {number} [input.timeout] milliseconds after which the receiver, once armed, ends, where that
 *   comes before its row's `longestWait`
 * @param {number} input.harnessEnd the board's harness-end lease: how long a receiver asked to stop
 *   watches its harness process before taking it as living
 * @param {number} input.presence the board's presence lease: the milliseconds each arming and renewal
 *   of the receiver's waiter lease keeps the member present
 * @param {number} input.interval the board's wake interval: the fewest milliseconds between two
 *   wakes, above 0, as the board's configuration holds it
 * @param {BoardId} input.receiver this receiver's own id
 * @param {object} input.effects what the receiver learns from, and does in, its process, as
 *   `receiverAnswers` takes them
 * @returns {Promise<{ handedOver: string[], failed: { id: string, status: unknown }[], ended: string,
 *   exit?: { stream: string, status: number, text: string } }>} the walk's result
 * @throws {BoardRefusal} what the walk throws: `bad-record`, before arming, for a session that is
 *   not a `SessionId`; any refusal of the port, a failure to commit a wake included, which makes no hand-over
 */
export function receive({ port, member, harness, session, runStart, atTurnEnd, timeout, interval, presence, harnessEnd, receiver, effects }) {
  return answeredWalk(receiverWalk({ member, harness, session, runStart, atTurnEnd, timeout, interval, presence, harnessEnd, receiver }), receiverAnswers({ port, member, effects }), RECEIVER_WALK);
}

/**
 * The answers to a receiver's asks (`receiverWalk`): the board's port, as the member, and the
 * receiver's process.
 *
 * @param {object} input
 * @param {import('../adapter.mjs').BoardPort} input.port
 * @param {MemberId} input.member
 * @param {object} input.effects `now()` in milliseconds, `sleep(ms)`, `process()` resolving to
 *   `{ stopped, sessionEnded }` (`processReading`),
 *   `harnessProcess()` resolving to the harness process the session runs in, undefined where it
 *   cannot be read, `run(argv)` resolving to `{ status }`, 0 where the command succeeded, and
 *   `serving()`, which tells whoever started the receiver that it is armed
 * @returns {Record<string, (ask: object) => unknown>} an answer for each kind of ask in `ASKS`
 */
export function receiverAnswers({ port, member, effects }) {
  return {
    [ASKS.process]: () => effects.process(),
    [ASKS.time]: () => effects.now(),
    [ASKS.harnessProcess]: () => effects.harnessProcess(),
    [ASKS.armed]: () => port.armedReceiver(member),
    [ASKS.presence]: () => port.ownPresence(member),
    [ASKS.record]: ({ event }) => port.recordBaseline(member, event),
    [ASKS.startRun]: (ask) => port.startRun(member, ask.session, { holder: ask.holder, keptForItsHolder: ask.keptForItsHolder }),
    [ASKS.lastWake]: () => port.lastWake(member),
    [ASKS.wait]: ({ ms }) => effects.sleep(ms),
    [ASKS.next]: ({ session: run, holder, timeout: wait, except }) => port.nextUnread(member, { session: run, holder, timeout: wait, except }),
    [ASKS.count]: ({ session: run, holder }) => port.unreadCount(member, run, holder),
    [ASKS.commit]: ({ session: run, ids, at, follows, holder }) => port.commitWake(member, { session: run, ids, at, follows, holder }),
    [ASKS.facts]: ({ reader, id }) => port.facts(reader, id),
    [ASKS.release]: ({ session: run, holder, ids }) => port.releaseHandOver(member, { session: run, holder, ids }),
    [ASKS.run]: ({ argv }) => effects.run(argv),
    [ASKS.serving]: () => effects.serving(),
  };
}
