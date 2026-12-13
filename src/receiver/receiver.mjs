import { fitsWake, framed, RENEWAL_NOTE, wakeRoom, wakeText } from './frame.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { requireSessionId } from '../session-id.mjs';
import { handOverCommand } from './harness-rows.mjs';
import { armedWaiter } from './waiter-record.mjs';


/**
 * The longest a receiver waits on the board at once. Between waits it learns whether a newer
 * receiver was armed, whether its session has ended and whether it is asked to stop, so this is
 * the longest it waits on after any of those holds.
 */
export const WAIT_SLICE_MS = 500;

/**
 * Runs one receiver of a member's session: arms it as the member's receiver, keeps the member's
 * record of it as its waiter (`armedWaiter`), and wakes the session through the harness's row with the
 * member's unread messages.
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
 * command hand-over that fails is reported for each message it held, and those messages are released
 * from the run's hand-overs (`releaseHandOver`), so the run is handed them again at the next look
 * the interval allows.
 *
 * **A receiver renews itself at its row's longest wait**, `longestWait`, counted from the start of
 * `receive`, before it reads its harness process and arms, as its harness counts a hook's time from
 * the hook's start; what the door does before calling `receive` is not counted, and the row's
 * longest wait leaves room for it. So its harness never ends it first: a receiver whose row hands
 * over by exiting commits a wake of no message and hands over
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
 * **A receiver keeps its member's record** (`armedWaiter`): it records its arming, with its waiter
 * lease of `presence` and its harness process, at once after arming, and renews that waiter lease a
 * `RENEWALS_PER_LEASE`th of it apart while it waits. Before it returns, so before an exit hand-over's
 * process ends, whatever ended it, it records its waiter ended: the member's waiter is not attached
 * once nothing of its session is waiting for a message, rather than for the rest of the lease. Where
 * its session has ended by then, whatever it saw first, it records first that its harness process
 * ended. A receiver retired by a newer arming the board holds when the change reads its armed
 * receiver changes nothing of the record, whether or not the newer one has recorded its arming yet, as the record's rules decide
 * (`armedWaiter` says where that stops). A receiver that ends by a thrown error records its end the
 * same way where the board can still be reached, and throws its error: a write that fails too does
 * not replace it.
 *
 * @param {object} input
 * @param {import('../adapter.mjs').BoardPort} input.port
 * @param {MemberId} input.member
 * @param {object} input.harness the harness's row
 * @param {SessionId} input.session the harness's session, whose run each wake hands messages to
 * @param {boolean} [input.newRun] whether this receiver starts a new run of its session
 * @param {number} [input.timeout] milliseconds after which the receiver, once armed, ends, where that
 *   comes before its row's `longestWait`
 * @param {number} input.presence the board's presence lease: the milliseconds each arming and renewal
 *   of the receiver's waiter lease keeps the member present
 * @param {number} input.interval the board's wake interval: the fewest milliseconds between two wakes
 * @param {BoardId} input.receiver this receiver's own id
 * @param {object} input.effects what the receiver learns from, and does in, its process:
 *   `now()` in milliseconds, `sleep(ms)`, `sessionEnded()`, `stopped()`, `harnessProcess()` resolving
 *   to the harness process the session runs in, undefined where it cannot be read, and `run(argv)`
 *   resolving to `{ status }`, 0 where the command succeeded
 * @returns {Promise<{ handedOver: string[], failed: { id: string, status: unknown }[], ended: string,
 *   exit?: { stream: string, status: number, text: string } }>} the ids handed over, the hand-overs
 *   that failed, and why it ended: `handed-over` or `renewed` (with the `exit` its row makes),
 *   `newer-receiver`, `not-armed` where the board no longer holds any receiver armed for the member,
 *   `session-ended`, `stopped` or `timeout`
 * @throws {BoardRefusal} `bad-record`, before arming, for a session that is not a `SessionId`; any
 *   refusal of the port, a failure to commit a wake included, which makes no hand-over
 */
export async function receive({ port, member, harness, session, newRun = false, timeout = Infinity, interval, presence, receiver, effects }) {
  const startedAt = effects.now();
  requireSessionId(session);
  const outcome = { handedOver: [], failed: [] };
  const endedFirst = endedInItsProcess(effects);
  if (endedFirst !== undefined) return { ...outcome, ended: endedFirst };
  const waiter = await armedWaiter({ port, member, session, receiver, presence, effects });
  let ended;
  try {
    ended = await served({ port, member, harness, session, newRun, startedAt, timeout, interval, receiver, waiter, effects, outcome });
  } catch (error) {
    await endedQuietly(waiter);
    throw error;
  }
  await waiter.end();
  return ended;
}

/** Where recording the end fails too, the error being thrown stays the one the caller learns of; the waiter lapses with its lease. */
async function endedQuietly(waiter) {
  try {
    await waiter.end();
  } catch {
    // reported by the error that ended the receiver
  }
}

/** Serves the session as the member's armed receiver until the receiver must end; `receive` says how. */
async function served({ port, member, harness, session, newRun, startedAt, timeout, interval, receiver, waiter, effects, outcome }) {
  if (newRun) await port.startRun(member, session);
  const handOver = HAND_OVERS[harness.handOver.by];
  const { deadline, atDeadline } = endOf(harness, handOver, { startedAt, now: effects.now() }, timeout);
  let lastWake = await port.lastWake(member);
  let wakeFrom = nextWakeFrom(lastWake, interval, effects.now());
  let leaseRenewalDue = waiter.leaseRenewalDue;
  for (;;) {
    const ended = await whyItMustEnd({ port, member, receiver, effects });
    if (ended !== undefined) return { ...outcome, ended };
    if (effects.now() >= deadline) return { ...outcome, ...(await atDeadline({ port, member, harness, session, lastWake, effects })) };
    if (effects.now() >= leaseRenewalDue) leaseRenewalDue = await waiter.renewLease();
    const wait = Math.min(WAIT_SLICE_MS, deadline - effects.now(), leaseRenewalDue - effects.now());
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
    const handedOver = await handOver.wake({ port, member, harness, session, wake, effects, outcome });
    if (handedOver !== undefined) return { ...outcome, ...handedOver };
  }
}

/**
 * When the receiver stops waiting, and what it does then: at its row's longest wait from `startedAt`
 * it renews, as its row does; at a `timeout` from `now` before that it ends quietly.
 */
function endOf(harness, handOver, { startedAt, now }, timeout) {
  const renewsAt = startedAt + harness.longestWait;
  const endsAt = now + timeout;
  if (renewsAt <= endsAt) return { deadline: renewsAt, atDeadline: handOver.atLongestWait };
  return { deadline: endsAt, atDeadline: async () => ({ ended: 'timeout' }) };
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
    wake: async ({ port, member, harness, session, wake, effects, outcome }) => {
      const { status } = await effects.run(handOverCommand(harness, { session, text: wake.text }));
      if (status === 0) outcome.handedOver.push(...wake.ids);
      else await failedHandOver({ port, member, session, wake, status, outcome });
      return undefined;
    },
    atLongestWait: async () => ({ ended: 'timeout' }),
  },
};

/** Reports a command hand-over that failed for each message it held, and releases them, so the run is handed them again. */
async function failedHandOver({ port, member, session, wake, status, outcome }) {
  outcome.failed.push(...wake.ids.map((id) => ({ id, status })));
  await port.releaseHandOver(member, { session, ids: wake.ids });
}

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
