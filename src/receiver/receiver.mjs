import { answeredWalk } from '../walk.mjs';
import { askedForKept } from './read-door.mjs';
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
 * @param {{ keptForItsHolder?: boolean } | undefined} [input.runStart] how this receiver starts its session's run, as `receiverWalk` takes it
 * @param {boolean} [input.atTurnEnd] whether it is started for its session's turn end, as `receiverWalk` takes it
 * @param {number} [input.timeout] milliseconds from now after which the receiver ends, what its arming
 *   takes among them, where that comes before its row's `longestWait`
 * @param {number} input.harnessEnd the board's harness-end lease: how long a receiver asked to stop
 *   watches its harness process before taking it as living
 * @param {number} input.presence the board's presence lease: the milliseconds each arming and renewal
 *   of the receiver's waiter lease keeps the member present
 * @param {number} [input.turnLease] the board's turn lease, as `receiverWalk` takes it
 * @param {number} input.interval the board's wake interval: the fewest milliseconds between two
 *   wakes, above 0, as the board's configuration holds it
 * @param {BoardId} input.receiver this receiver's own id
 * @param {import('./read-door.mjs').KeptReads} input.kept the member's kept reads on this board, which
 *   the receiver asks for again as `receiverWalk` says (`askedForKept`)
 * @param {object} input.effects what the receiver learns from, and does in, its process, as
 *   `receiverAnswers` takes them
 * @param {Set<string>} [input.asking] the kept reads whose ask still waits on the board, which the
 *   caller gives to learn, however the receiver ends, whether it left one waiting
 * @returns {Promise<{ handedOver: string[], failed: { id: string, status: unknown }[], ended: string,
 *   exit?: { stream: string, status: number, text: string } }>} the walk's result
 * @throws {BoardRefusal} what the walk throws: `bad-record`, before arming, for a session that is
 *   not a `SessionId`; any refusal of the port, a failure to commit a wake included, which makes no hand-over
 */
export function receive({ port, member, harness, session, runStart, atTurnEnd, timeout, interval, presence, turnLease, harnessEnd, receiver, kept, effects, asking }) {
  return answeredWalk(receiverWalk({ member, harness, session, runStart, atTurnEnd, timeout, interval, presence, turnLease, harnessEnd, receiver }), receiverAnswers({ port, member, kept, effects, asking }), RECEIVER_WALK);
}

/**
 * The answers to a receiver's asks (`receiverWalk`): the board's port, as the member, and the
 * receiver's process.
 *
 * @param {object} input
 * @param {import('../adapter.mjs').BoardPort} input.port
 * @param {MemberId} input.member
 * @param {import('./read-door.mjs').KeptReads} input.kept
 * @param {object} input.effects `now()` in milliseconds, `sleep(ms)`, `process()` resolving to
 *   `{ stopped, sessionEnded }` (`processReading`),
 *   `harnessProcess()` resolving to the harness process the session runs in, undefined where it
 *   cannot be read, `says({ session, ofItsTurn })`, what the harness says of its conversation, `run(argv)` resolving to `{ status }`, 0 where the command succeeded, and
 *   `serving()`, which tells whoever started the receiver that it is armed
 * @returns {Record<string, (ask: object) => unknown>} an answer for each kind of ask in `ASKS`; the
 *   member's kept reads are asked for by the deadline the walk gives (`askedForKept`), and an id whose
 *   earlier ask still waits on the board is not asked again, so asks do not pile up over renewals
 *   while the board cannot be reached
 */
export function receiverAnswers({ port, member, kept, effects, asking = new Set() }) {
  return {
    [ASKS.process]: () => effects.process(),
    [ASKS.time]: () => effects.now(),
    [ASKS.harnessProcess]: () => effects.harnessProcess(),
    [ASKS.armed]: () => port.armedReceiver(member),
    [ASKS.presence]: () => port.ownPresence(member),
    [ASKS.record]: ({ event }) => port.recordBaseline(member, event),
    [ASKS.startRun]: (ask) => port.startRun(member, ask.session, { holder: ask.holder, keptForItsHolder: ask.keptForItsHolder }),
    [ASKS.conversations]: ({ holder }) => port.conversationsUnder(member, holder),
    [ASKS.says]: ({ session, ofItsTurn }) => effects.says({ session, ofItsTurn }),
    [ASKS.lastWake]: () => port.lastWake(member),
    [ASKS.wait]: ({ ms }) => effects.sleep(ms),
    [ASKS.next]: ({ session: run, holder, timeout: wait, except }) => port.nextUnread(member, { session: run, holder, timeout: wait, except }),
    [ASKS.count]: ({ session: run, holder }) => port.unreadCount(member, run, holder),
    [ASKS.commit]: ({ session: run, ids, at, follows, holder }) => port.commitWake(member, { session: run, ids, at, follows, holder }),
    [ASKS.facts]: ({ reader, id }) => port.facts(reader, id),
    [ASKS.release]: ({ session: run, holder, ids }) => port.releaseHandOver(member, { session: run, holder, ids }),
    [ASKS.run]: ({ argv }) => effects.run(argv),
    [ASKS.serving]: () => effects.serving(),
    [ASKS.attached]: ({ receiver }) => effects.attached(receiver),
    [ASKS.keptReads]: async ({ until }) => askedForKept({ reachPort: async () => port, member, kept, clock: effects, until, asking }).catch(() => undefined),
  };
}
