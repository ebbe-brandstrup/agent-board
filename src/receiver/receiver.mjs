import { framed } from './frame.mjs';
import { requireSessionId } from '../session-id.mjs';
import { handOverCommand } from './harness-rows.mjs';

/** How long the member stays present after each heartbeat its receiver keeps. */
export const HEARTBEAT_TTL_MS = 30_000;

/** How often, at the least, a waiting receiver renews its heartbeat: well within its time to live. */
export const HEARTBEAT_EVERY_MS = HEARTBEAT_TTL_MS / 3;

/**
 * The longest a receiver waits on the board at once. Between waits it learns whether a newer
 * receiver was armed, whether its session has ended and whether it is asked to stop, so this is
 * the longest it waits on after any of those holds.
 */
export const WAIT_SLICE_MS = 500;

/**
 * Runs one receiver of a member's session: arms it as the member's receiver, keeps the member's
 * heartbeat, and hands each unread message to the member into the session through the harness's
 * row, framed by `framed` within the row's `maxBytes`.
 *
 * The receiver settles nothing: a message stays unread until a session's own prompt-side event
 * marks it read. It records each hand-over by its session and message before making it, and takes
 * only messages not yet handed to its session in its run, so a run of a session is handed each
 * message at most once, whether or not its read is ever recorded, apart from the run's start, which
 * is not ordered against the run's other receivers. A receiver that starts a new run
 * of its session, once it is armed, starts the run with no hand-overs recorded, so a message handed
 * to an earlier run and never read, as one whose process ended before it showed the message, is
 * handed to the new run, as it is to the member's next session. A hand-over another receiver of the
 * run recorded first is not made, nor one of a message whose read the board holds once the hand-over
 * is recorded; one that fails is reported, and reaches only a later run.
 *
 * The receiver does not arm where its session has already ended or it is asked to stop. It ends,
 * handing nothing more over, once a newer receiver is armed for the member or none is, once its
 * session has ended, once it is asked to stop, or at its timeout; it checks each before every wait
 * and again before every hand-over. A row that hands over by exiting ends the receiver at its first hand-over.
 *
 * @param {object} input
 * @param {import('../adapter.mjs').BoardPort} input.port
 * @param {MemberId} input.member
 * @param {object} input.harness the harness's row
 * @param {SessionId} input.session the harness's session, which each hand-over is recorded under
 * @param {boolean} [input.newRun] whether this receiver starts a new run of its session
 * @param {number} [input.timeout] milliseconds after which a receiver that is still waiting ends
 * @param {BoardId} input.receiver this receiver's own id
 * @param {object} input.effects what the receiver learns from, and does in, its process:
 *   `now()` in milliseconds, `sessionEnded()`, `stopped()`, and `run(argv)` resolving to `{ status }`,
 *   0 where the command succeeded
 * @returns {Promise<{ handedOver: string[], failed: { id: string, status: unknown }[], ended: string,
 *   exit?: { stream: string, status: number, text: string } }>} the ids handed over, the hand-overs
 *   that failed, and why it ended: `handed-over` (with the `exit` its row makes), `newer-receiver`,
 *   `not-armed` where the board no longer holds any receiver armed for the member, `session-ended`,
 *   `stopped` or `timeout`
 * @throws {BoardRefusal} `bad-record`, before arming, for a session that is not a `SessionId`; any
 *   refusal of the port, a failure to record a hand-over included, which makes no hand-over
 */
export async function receive({ port, member, harness, session, newRun = false, timeout, receiver, effects }) {
  requireSessionId(session);
  const outcome = { handedOver: [], failed: [] };
  const endedFirst = endedInItsProcess(effects);
  if (endedFirst !== undefined) return { ...outcome, ended: endedFirst };
  await port.armReceiver(member, receiver);
  if (newRun) await port.startRun(member, session);
  const deadline = timeout === undefined ? Infinity : effects.now() + timeout;
  let heartbeatDue = -Infinity;
  for (;;) {
    const ended = (await whyItMustEnd({ port, member, receiver, effects })) ?? (effects.now() >= deadline ? 'timeout' : undefined);
    if (ended !== undefined) return { ...outcome, ended };
    if (effects.now() >= heartbeatDue) heartbeatDue = await keepHeartbeat(port, member, effects.now());
    const wait = Math.min(WAIT_SLICE_MS, deadline - effects.now(), heartbeatDue - effects.now());
    const message = await port.nextUnread(member, { session, timeout: wait });
    if (message === undefined) continue;
    const endedHolding = await whyItMustEnd({ port, member, receiver, effects });
    if (endedHolding !== undefined) return { ...outcome, ended: endedHolding };
    if (!(await port.recordHandOver(member, session, message.id))) continue;
    if (await isRead(port, member, message.id)) continue;
    const text = framed(message, { reader: member, maxBytes: harness.maxBytes });
    const exit = await HAND_OVERS[harness.handOver.by]({ harness, session, message, text, effects, outcome });
    if (exit !== undefined) return { ...outcome, ended: 'handed-over', exit };
  }
}

/** Each way a row hands a message over. An exit hand-over is the receiver's end; a command's is not. */
const HAND_OVERS = {
  exit: async ({ harness, message, text, outcome }) => {
    outcome.handedOver.push(message.id.toString());
    return { stream: harness.handOver.stream, status: harness.handOver.status, text };
  },
  command: async ({ harness, session, message, text, effects, outcome }) => {
    const { status } = await effects.run(handOverCommand(harness, { session, text }));
    if (status === 0) outcome.handedOver.push(message.id.toString());
    else outcome.failed.push({ id: message.id.toString(), status });
    return undefined;
  },
};

function endedInItsProcess(effects) {
  if (effects.stopped()) return 'stopped';
  if (effects.sessionEnded()) return 'session-ended';
  return undefined;
}

async function whyItMustEnd({ port, member, receiver, effects }) {
  const ended = endedInItsProcess(effects);
  if (ended !== undefined) return ended;
  const armed = await port.armedReceiver(member);
  if (armed === undefined) return 'not-armed';
  if (!receiver.equals(armed)) return 'newer-receiver';
  return undefined;
}

/**
 * Whether the board holds the message's read. A receiver asks once its hand-over is recorded: a read
 * is never undone, and a hand-over record goes only once its message's read is held, so a message
 * seen unread whose record was removed before this receiver checked it is seen read here. That keeps
 * a run from being handed a message it has read, whatever order the board's own reads come in.
 */
async function isRead(port, member, id) {
  return (await port.facts(member, id)).read !== undefined;
}

/** @returns {Promise<number>} when the next heartbeat is due */
async function keepHeartbeat(port, member, now) {
  await port.heartbeat(member, HEARTBEAT_TTL_MS);
  return now + HEARTBEAT_EVERY_MS;
}
