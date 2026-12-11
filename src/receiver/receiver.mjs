import { fitsWake, framed, RENEWAL_NOTE, wakeRoom, wakeText } from './frame.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { requireSessionId } from '../session-id.mjs';
import { handOverCommand } from './harness-rows.mjs';

/** How many times a waiting receiver renews its heartbeat within the presence lease it writes. */
export const HEARTBEATS_PER_LEASE = 3;

/**
 * The longest a receiver waits on the board at once. Between waits it learns whether a newer
 * receiver was armed, whether its session has ended and whether it is asked to stop, so this is
 * the longest it waits on after any of those holds.
 */
export const WAIT_SLICE_MS = 500;

/**
 * Runs one receiver of a member's session: arms it as the member's receiver, keeps the member's
 * heartbeat, and wakes the session through the harness's row with the member's unread messages.
 *
 * **A wake** carries the oldest unread messages not yet handed to the session's run, as many as fit
 * within the row's `maxBytes` (`wakeText`), framed by `framed`, and says how many more wait. What
 * does not fit is left on the board, unread and not handed, for a later wake. The receiver wakes the
 * session at most once per `interval`: it waits until `interval` has passed since the member's last
 * wake, which the board holds, so the bound holds across the receivers of the member however many
 * messages arrive.
 *
 * **A wake is one fact, committed whole** (`commitWake`) before it is made: the receiver gathers it
 * writing nothing, checks it still owns the member, and commits which messages it hands to the run
 * and when, following the last wake it knows of. A receiver that must end before the commit, or
 * whose commit fails, leaves nothing recorded. A commit the board refuses, because another receiver
 * of the run handed one of its messages first or another receiver woke the session since the last
 * wake this one knows of, records nothing, and the receiver looks again once the interval since the
 * member's last wake has passed. A message whose read the board holds
 * once the wake is committed is left out of it.
 *
 * **A receiver settles nothing**: a message stays unread until a session's own prompt-side event
 * marks it read. A run of a session is handed each message at most once, whether or not its read is
 * ever recorded, apart from the run's start, which is not ordered against the run's other
 * receivers. A receiver that starts a new run of its session, once it is armed, starts the run
 * handed nothing, so a message handed to an earlier run and never read, as one whose process ended
 * before it showed the message, is handed to the new run, as it is to the member's next session. A
 * wake that fails is reported for each message it held, which reach only a later run.
 *
 * **A receiver renews itself at its row's longest wait**, `longestWait`, so its harness never ends
 * it first: a receiver whose row hands over by exiting commits a wake of no message and hands over
 * `RENEWAL_NOTE`, whose turn arms the session's next receiver, so an idle session stays reachable
 * however long it is idle. The interval does not hold a renewal back, since the session would hear
 * nothing after it. A renewal is committed as any wake is, so one the board refuses, because another
 * receiver woke the session since this one's last known wake, ends the receiver as displaced by a
 * newer one, waking nothing. A row with no longest wait never renews. A `timeout` before the row's longest
 * wait ends the receiver quietly, waking nothing, so no setting wakes the session more often than
 * the interval allows.
 *
 * The receiver does not arm where its session has already ended or it is asked to stop. It ends,
 * handing nothing more over, once a newer receiver is armed for the member or none is, once its
 * session has ended, once it is asked to stop, at its timeout or at its row's longest wait; it
 * checks each before every look and again before committing a wake. A row that hands over by
 * exiting ends the receiver at its first wake.
 *
 * **A receiver that ends while it is still the member's armed one withdraws the member's presence**
 * before it returns, so before an exit hand-over's process ends, whatever ended it: the member is
 * not present once nothing of its session is waiting for a message, rather than for the rest of the
 * lease its last heartbeat wrote. A receiver a newer one retired leaves presence to the newer one.
 * A receiver that ends by a thrown error withdraws the same way where the board can still be reached,
 * and throws its error: a withdrawal that fails too does not replace it.
 * Presence is withdrawn by a heartbeat of no lease. A newer receiver armed between the check and
 * the withdrawal has its presence withdrawn for at most a third of the lease, until its next
 * heartbeat.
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
 * @param {number} input.interval the board's wake interval: the fewest milliseconds between two wakes
 * @param {BoardId} input.receiver this receiver's own id
 * @param {object} input.effects what the receiver learns from, and does in, its process:
 *   `now()` in milliseconds, `sleep(ms)`, `sessionEnded()`, `stopped()`, and `run(argv)` resolving to
 *   `{ status }`, 0 where the command succeeded
 * @returns {Promise<{ handedOver: string[], failed: { id: string, status: unknown }[], ended: string,
 *   exit?: { stream: string, status: number, text: string } }>} the ids handed over, the hand-overs
 *   that failed, and why it ended: `handed-over` or `renewed` (with the `exit` its row makes),
 *   `newer-receiver`, `not-armed` where the board no longer holds any receiver armed for the member,
 *   `session-ended`, `stopped` or `timeout`
 * @throws {BoardRefusal} `bad-record`, before arming, for a session that is not a `SessionId`; any
 *   refusal of the port, a failure to commit a wake included, which makes no hand-over
 */
export async function receive({ port, member, harness, session, newRun = false, timeout = Infinity, interval, presence, receiver, effects }) {
  requireSessionId(session);
  const outcome = { handedOver: [], failed: [] };
  const endedFirst = endedInItsProcess(effects);
  if (endedFirst !== undefined) return { ...outcome, ended: endedFirst };
  await port.armReceiver(member, receiver);
  let ended;
  try {
    ended = await served({ port, member, harness, session, newRun, timeout, interval, presence, receiver, effects, outcome });
  } catch (error) {
    await withdrawnQuietly(port, member, receiver);
    throw error;
  }
  await withdrawnWhileArmed(port, member, receiver);
  return ended;
}

async function withdrawnWhileArmed(port, member, receiver) {
  if (receiver.equals(await port.armedReceiver(member))) await port.heartbeat(member, 0);
}

/** Where the withdrawal fails too, the error being thrown stays the one the caller learns of; presence lapses with its lease. */
async function withdrawnQuietly(port, member, receiver) {
  try {
    await withdrawnWhileArmed(port, member, receiver);
  } catch {
    // reported by the error that ended the receiver
  }
}

/** Serves the session as the member's armed receiver until the receiver must end; `receive` says how. */
async function served({ port, member, harness, session, newRun, timeout, interval, presence, receiver, effects, outcome }) {
  if (newRun) await port.startRun(member, session);
  const handOver = HAND_OVERS[harness.handOver.by];
  const { deadline, atDeadline } = endOf(harness, handOver, effects.now(), timeout);
  let lastWake = await port.lastWake(member);
  let wakeFrom = nextWakeFrom(lastWake, interval, effects.now());
  let heartbeatDue = -Infinity;
  for (;;) {
    const ended = await whyItMustEnd({ port, member, receiver, effects });
    if (ended !== undefined) return { ...outcome, ended };
    if (effects.now() >= deadline) return { ...outcome, ...(await atDeadline({ port, member, harness, session, lastWake, effects })) };
    if (effects.now() >= heartbeatDue) heartbeatDue = await keepHeartbeat(port, member, effects.now(), presence);
    const wait = Math.min(WAIT_SLICE_MS, deadline - effects.now(), heartbeatDue - effects.now());
    if (effects.now() < wakeFrom) {
      await effects.sleep(Math.min(wait, wakeFrom - effects.now()));
      continue;
    }
    const first = await port.nextUnread(member, { session, timeout: wait });
    if (first === undefined) continue;
    const gathered = await gatheredWake({ port, member, harness, session, first });
    const endedWhileGathering = await whyItMustEnd({ port, member, receiver, effects });
    if (endedWhileGathering !== undefined) return { ...outcome, ended: endedWhileGathering };
    const waitingAfter = Math.max(0, (await port.unreadCount(member, session)) - gathered.length);
    const at = effects.now();
    if (!(await port.commitWake(member, { session, ids: gathered.map(({ id }) => id.toString()), at, follows: lastWake }))) {
      lastWake = await port.lastWake(member);
      wakeFrom = nextWakeFrom(lastWake, interval, effects.now());
      continue;
    }
    lastWake = at;
    wakeFrom = at + interval;
    const wake = await committedWake({ port, member, gathered, waitingAfter });
    if (wake.ids.length === 0) continue;
    const handedOver = await handOver.wake({ harness, session, wake, effects, outcome });
    if (handedOver !== undefined) return { ...outcome, ...handedOver };
  }
}

/**
 * When the receiver stops waiting, and what it does then: at its row's longest wait it renews, as
 * its row does; at a `timeout` before that it ends quietly.
 */
function endOf(harness, handOver, now, timeout) {
  const renewsAt = now + harness.longestWait;
  if (renewsAt <= now + timeout) return { deadline: renewsAt, atDeadline: handOver.atLongestWait };
  return { deadline: now + timeout, atDeadline: async () => ({ ended: 'timeout' }) };
}

/**
 * The messages of the wake that starts with `first`: it and each next unread message not handed to
 * the run, while their frames fit within the row's bound, gathered without writing anything. The
 * message that does not fit is left as it is.
 *
 * @returns {Promise<{ id: BoardId, frame: string }[]>}
 */
async function gatheredWake({ port, member, harness, session, first }) {
  const gathered = [];
  for (let message = first; message !== undefined; message = await port.nextUnread(member, { session, timeout: 0, except: gathered.map(({ id }) => id) })) {
    const { maxBytes, lineEndBytes } = harness;
    const frame = framed(message, { reader: member, maxBytes: wakeRoom(maxBytes, lineEndBytes), lineEndBytes });
    if (!fitsWake([...gathered.map((each) => each.frame), frame], maxBytes, lineEndBytes)) break;
    gathered.push({ id: message.id, frame });
  }
  return gathered;
}

/**
 * The wake as it is made once committed: the gathered messages whose read the board does not hold,
 * and how many more wait for the run, as counted before the commit. A board's refusal here does not
 * stop a committed wake being made: a message whose read the board refuses to tell is taken as
 * unread.
 *
 * @returns {Promise<{ ids: string[], text: string }>}
 */
async function committedWake({ port, member, gathered, waitingAfter }) {
  const unread = [];
  for (const each of gathered) if (!(await isReadAsFarAsKnown(port, member, each.id))) unread.push(each);
  if (unread.length === 0) return { ids: [], text: '' };
  return { ids: unread.map(({ id }) => id.toString()), text: wakeText(unread.map(({ frame }) => frame), waitingAfter) };
}

/**
 * Each way a row hands a wake over, and what its receiver does at its row's longest wait. An exit
 * hand-over is the receiver's end, and at its longest wait it renews the receiver; a command's goes
 * on, and its row has no longest wait.
 */
const HAND_OVERS = {
  exit: {
    wake: async ({ harness, wake, outcome }) => {
      outcome.handedOver.push(...wake.ids);
      return { ended: 'handed-over', exit: exitOf(harness, wake.text) };
    },
    atLongestWait: async ({ port, member, harness, session, lastWake, effects }) => {
      if (!(await port.commitWake(member, { session, ids: [], at: effects.now(), follows: lastWake }))) return { ended: 'newer-receiver' };
      return { ended: 'renewed', exit: exitOf(harness, RENEWAL_NOTE) };
    },
  },
  command: {
    wake: async ({ harness, session, wake, effects, outcome }) => {
      const { status } = await effects.run(handOverCommand(harness, { session, text: wake.text }));
      if (status === 0) outcome.handedOver.push(...wake.ids);
      else outcome.failed.push(...wake.ids.map((id) => ({ id, status })));
      return undefined;
    },
    atLongestWait: async () => ({ ended: 'timeout' }),
  },
};

function exitOf(harness, text) {
  return { stream: harness.handOver.stream, status: harness.handOver.status, text };
}

/**
 * @param {number | undefined} lastWake when the member's session was last woken, as the board holds it
 * @returns {number} the earliest time the session may be woken again; a last wake later than `now`,
 *   as a clock set ahead would record, counts as `now`, so it holds a wake back one interval at most
 */
function nextWakeFrom(lastWake, interval, now) {
  return lastWake === undefined ? -Infinity : Math.min(lastWake, now) + interval;
}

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
 * Whether the board holds the message's read. A receiver asks once its wake is committed: a read is
 * never undone, and a message leaves what a run was handed only once its read is held, so a message
 * seen unread whose hand-over went before this receiver committed is seen read here. That keeps a
 * run from being handed a message it has read, whatever order the board's own reads come in, which
 * is why the question cannot move before the commit. Where the board refuses to answer, the message
 * is taken as unread, since handing a read message again is a second read, which changes nothing,
 * while leaving a committed message out would strand it until the session's next run. Any other
 * error is not the board's answer, such as a fault in the code, and is thrown.
 */
async function isReadAsFarAsKnown(port, member, id) {
  try {
    return (await port.facts(member, id)).read !== undefined;
  } catch (error) {
    if (error instanceof BoardRefusal) return false;
    throw error;
  }
}

/** @returns {Promise<number>} when the next heartbeat is due */
async function keepHeartbeat(port, member, now, presence) {
  await port.heartbeat(member, presence);
  return now + presence / HEARTBEATS_PER_LEASE;
}
